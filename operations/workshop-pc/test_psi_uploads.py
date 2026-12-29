import hashlib
import io
import json
import os
from datetime import date
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
from PIL import Image
from pillow_heif import from_pillow
from psi_uploads import (
    Connection, RequestFailure, SessionStore, _ReturnToMenu, _parse_job_date, _parse_job_type, _reuse_invoice_job,
    _remove_legacy_vehicle_index,
    create_folder_from_manifest, create_job_folder, create_manual_job,
    ensure_object, folder_label_for, import_manifest_inbox, invoice_identity, manifest_for,
    local_folder_scan, linked_job_manifests, archive_exact_source_duplicates, update_duplicate_review, mark_folder_review,
    prepare_file, process_job, published_invoice_for_job,
    sync_job_folders,
)


class WorkshopImporterTests(unittest.TestCase):
    def test_folder_review_does_not_erase_completed_upload_receipts(self):
        path = self.folder / '.psi-upload-status.json'
        path.write_text(json.dumps({'photos/car.jpg': {'status': 'uploaded', 'record_id': 'protected'}}))
        mark_folder_review(self.folder, 'Locked file')
        state = json.loads(path.read_text())
        self.assertEqual(state['photos/car.jpg']['record_id'], 'protected')
        self.assertEqual(state['status'], 'needs_review')

    def test_exact_duplicates_archived_preserving_uploaded_source_and_bytes(self):
        first = self.image(category='Workshop photos')
        copy = first.parent / 'another-name.jpg'
        copy.write_bytes(first.read_bytes())
        os.utime(copy, (time.time() - 10, time.time() - 10))
        state = {str(first.relative_to(self.folder)): {'status': 'uploaded', 'record_id': 'saved'}}
        changes = archive_exact_source_duplicates(self.folder, state)
        self.assertEqual(len(changes), 1)
        self.assertTrue(first.exists())
        self.assertFalse(copy.exists())
        self.assertEqual((self.folder / changes[0]['archived']).read_bytes(), first.read_bytes())
        self.assertEqual(state[str(first.relative_to(self.folder))]['record_id'], 'saved')
        self.assertEqual(archive_exact_source_duplicates(self.folder, state), [])

    def test_different_content_categories_and_unfinished_sources_preserved(self):
        first = self.image(category='Workshop photos')
        other = first.parent / 'different.jpg'
        Image.new('RGB', (20, 20), 'red').save(other)
        docs = self.folder / "Documents + DTC's"
        docs.mkdir()
        (docs / first.name).write_bytes(first.read_bytes())
        new_copy = first.parent / 'still-copying.jpg'
        new_copy.write_bytes(first.read_bytes())
        self.assertEqual(archive_exact_source_duplicates(self.folder, {}), [])
        self.assertTrue(other.exists())
        self.assertTrue(new_copy.exists())
        self.assertTrue((docs / first.name).exists())

    def test_duplicate_invoice_review_uses_ids_and_respects_approved_link(self):
        root, primary, linked, connection = self.linked_workspace_fixture()
        primary_job = {'id': self.manifest['job_id'], 'customer_id': self.manifest['customer_id'],
                       'vehicle_id': self.manifest['vehicle_id'], 'job_date': self.manifest['job_date'], 'reference': 'PSI-TEST'}
        invoice_job = {**primary_job, 'id': linked['job_id'], 'reference': 'XERO INV-1649'}
        update_duplicate_review(root, [primary_job, invoice_job], [])
        report = json.loads((root / '.psi-duplicate-review.json').read_text())
        self.assertEqual(report['same_visit_invoice_candidates'], [])
        (primary / '.psi-linked-jobs.json').unlink()
        update_duplicate_review(root, [primary_job, invoice_job], [])
        report = json.loads((root / '.psi-duplicate-review.json').read_text())
        self.assertEqual(len(report['same_visit_invoice_candidates']), 1)
        invoice_job['vehicle_id'] = 'other-vehicle'
        update_duplicate_review(root, [primary_job, invoice_job], [])
        self.assertEqual(json.loads((root / '.psi-duplicate-review.json').read_text())['same_visit_invoice_candidates'], [])

    def linked_workspace_fixture(self):
        root = self.folder / 'root'
        primary = create_folder_from_manifest(root, {**self.manifest, 'customer_name': 'Daniel'})
        linked = {**self.manifest, 'job_id': 'a4300000-0000-4000-8000-000000000002',
                  'reference': 'XERO INV-1649', 'customer_name': 'Daniel'}
        (primary / '.psi-linked-jobs.json').write_text(json.dumps({
            'schema': 1, 'primary_job_id': self.manifest['job_id'], 'jobs': [linked]}))
        class Fake:
            url = 'https://test.supabase.co'
            verified_jobs = {self.manifest['job_id']: {**self.manifest, 'customer_name': 'Daniel'},
                             linked['job_id']: linked}
            def call(inner, *args, **kwargs):
                raise AssertionError('No unverified network request expected')
        return root, primary, linked, Fake()

    def test_linked_invoice_workspace_is_one_folder_after_repeated_sync(self):
        root, primary, linked, connection = self.linked_workspace_fixture()
        original = self.image()
        for _ in range(3):
            self.assertEqual(create_folder_from_manifest(root, linked, connection=connection), primary)
        jobs, review = local_folder_scan(root)
        self.assertEqual(jobs, [primary])
        self.assertEqual(review, [])
        self.assertTrue(original.exists())

    def test_linked_workspace_rejects_different_vehicle_and_offline_use(self):
        root, primary, linked, connection = self.linked_workspace_fixture()
        with self.assertRaises(ValueError):
            create_folder_from_manifest(root, linked)
        linked['vehicle_id'] = 'a4200000-0000-4000-8000-000000000002'
        (primary / '.psi-linked-jobs.json').write_text(json.dumps({
            'schema': 1, 'primary_job_id': self.manifest['job_id'], 'jobs': [linked]}))
        with self.assertRaises(ValueError):
            create_folder_from_manifest(root, linked, connection=connection)

    def test_linked_invoice_pdf_deduplicates_without_writes(self):
        root, primary, linked, connection = self.linked_workspace_fixture()
        pdf = primary / 'Invoice archive' / 'INV-1649.pdf'
        pdf.write_bytes(b'%PDF-1.7\nfixture\n%%EOF')
        os.utime(pdf, (time.time() - 10, time.time() - 10))
        record_id = '00000000-0000-4000-8000-000000001649'
        owner = {'customer_id': self.manifest['customer_id'], 'vehicle_id': self.manifest['vehicle_id']}
        fixture_digest = hashlib.sha256(pdf.read_bytes()).hexdigest()
        def read_only(path, method='GET', **kwargs):
            self.assertEqual(method, 'GET')
            self.assertIn('customer_id=eq.' + owner['customer_id'], path)
            self.assertIn('vehicle_id=eq.' + owner['vehicle_id'], path)
            if path.startswith('/rest/v1/vault_assets?'):
                return [{'record_id': record_id, 'sha256': fixture_digest, **owner}]
            self.assertTrue(path.startswith('/rest/v1/vault_records?'))
            if 'invoice_canonical_id=eq.' in path:
                return []
            return [{'id': record_id, 'title': 'Xero invoice INV-1649', **owner}]
        connection.call = read_only
        state = process_job(primary, connection)
        entry = state[str(pdf.relative_to(primary))]
        self.assertEqual(entry['record_id'], record_id)
        self.assertTrue(entry['deduplicated'])
        process_job(primary, connection)
        pdf.write_bytes(b'%PDF-1.7\nDISTINCT revision\n%%EOF')
        os.utime(pdf, (time.time() - 10, time.time() - 10))
        state = process_job(primary, connection)
        entry = state[str(pdf.relative_to(primary))]
        self.assertEqual(entry['status'], 'needs_review')
        self.assertIn('Different PDF', entry['error'])
        self.assertTrue(pdf.exists())

    def test_invoice_job_reused_only_after_staff_selection(self):
        vehicle = {'id': 'vehicle', 'customer_id': 'customer'}
        job = {'id': 'job', 'vehicle_id': 'vehicle', 'customer_id': 'customer',
               'reference': 'XERO INV-1653 - WKE590', 'title': 'Xero invoice INV-1653',
               'job_date': '2026-10-06', 'booking_request_id': None}
        class Fake:
            writes = []
            def call(inner, path, method='GET', data=None, **kwargs):
                if method == 'PATCH':
                    inner.writes.append((path, data))
                    return [{**job, **data}]
                if path.startswith('/rest/v1/vault_records'):
                    return [{'id': 'invoice', 'kind': 'invoice'}]
                return [job, {**job, 'id': 'other', 'customer_id': 'other'}]
        c = Fake()
        result = _reuse_invoice_job(c, vehicle, 'Diagnosis', lambda _: '1')
        self.assertEqual(result['id'], 'job')
        self.assertEqual(result['job_date'], '2026-10-06')
        self.assertEqual(len(c.writes), 1)
        c.writes.clear()
        self.assertIsNone(_reuse_invoice_job(c, vehicle, 'Diagnosis', lambda _: '0'))
        self.assertEqual(c.writes, [])

    def test_invoice_reuse_excludes_jobs_with_workshop_records_or_bookings(self):
        vehicle = {'id': 'vehicle', 'customer_id': 'customer'}
        class Fake:
            def call(inner, path, method='GET', **kwargs):
                self.assertEqual(method, 'GET')
                if path.startswith('/rest/v1/vault_records'):
                    return [{'kind': 'invoice'}, {'kind': 'media'}]
                return [{'id': 'job', **{'vehicle_id': 'vehicle', 'customer_id': 'customer'},
                         'reference': 'XERO INV-1653 - WKE590', 'title': 'Xero invoice INV-1653'}]
        self.assertIsNone(_reuse_invoice_job(Fake(), vehicle, 'Diagnosis', lambda _: self.fail('No prompt expected')))

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.folder = Path(self.temp.name)
        self.manifest = {
            'schema': 1, 'project_ref': 'test',
            'job_id': 'a4300000-0000-4000-8000-000000000001',
            'customer_id': 'a4100000-0000-4000-8000-000000000001',
            'vehicle_id': 'a4200000-0000-4000-8000-000000000001',
            'registration': 'ABC123', 'reference': 'PSI-TEST', 'job_date': '2026-09-08',
        }
        (self.folder / 'psi-job.json').write_text(json.dumps(self.manifest))

    def tearDown(self):
        self.temp.cleanup()

    def image(self, category='photos'):
        folder = self.folder / category
        folder.mkdir(exist_ok=True)
        path = folder / 'car.jpg'
        exif = Image.Exif()
        exif[270] = 'Private camera metadata'
        Image.new('RGB', (2400, 3600), 'silver').save(path, exif=exif)
        os.utime(path, (time.time() - 10, time.time() - 10))
        return path

    def test_compression_is_bounded_strips_metadata_and_keeps_original(self):
        path = self.image()
        original = path.read_bytes()
        prepared, thumbnail, mime = prepare_file(path)
        self.assertEqual(mime, 'image/jpeg')
        with Image.open(io.BytesIO(prepared)) as image:
            self.assertEqual(image.size, (1067, 1600))
            self.assertFalse(image.getexif())
        with Image.open(io.BytesIO(thumbnail)) as image:
            self.assertLessEqual(max(image.size), 360)
        self.assertEqual(path.read_bytes(), original)

    def test_heic_is_converted_to_jpeg_and_keeps_original(self):
        folder = self.folder / 'Workshop photos'
        folder.mkdir(exist_ok=True)
        path = folder / 'phone-photo.HEIC'
        from_pillow(Image.new('RGB', (2400, 1600), 'blue')).save(path, quality=90)
        os.utime(path, (time.time() - 10, time.time() - 10))
        original = path.read_bytes()

        prepared, thumbnail, mime = prepare_file(path)

        self.assertEqual(mime, 'image/jpeg')
        with Image.open(io.BytesIO(prepared)) as image:
            self.assertEqual(image.format, 'JPEG')
            self.assertLessEqual(max(image.size), 1600)
        with Image.open(io.BytesIO(thumbnail)) as image:
            self.assertLessEqual(max(image.size), 360)
        self.assertEqual(path.read_bytes(), original)

        state = process_job(self.folder)
        self.assertEqual(state['Workshop photos\\phone-photo.HEIC']['status'], 'prepared')
        prepared_folder = self.folder / '.psi-prepared' / 'Workshop photos'
        self.assertEqual(len(list(prepared_folder.glob('*.jpg'))), 2)

    def test_pdf_preserved_and_disguised_file_rejected(self):
        path = self.folder / 'dyno.pdf'
        pdf = b'%PDF-1.7\nTest fixture\n%%EOF'
        path.write_bytes(pdf)
        self.assertEqual(prepare_file(path), (pdf, None, 'application/pdf'))
        path.write_bytes(b'<html>not a PDF</html>')
        with self.assertRaises(ValueError):
            prepare_file(path)

    def test_invoice_identity_matches_workshop_and_xero_titles(self):
        self.assertEqual(invoice_identity('Invoice INV-1642.pdf'), 'INV1642')
        self.assertEqual(invoice_identity('Xero invoice INV-1642'), 'INV1642')
        self.assertEqual(invoice_identity('INV_1642.PDF'), 'INV1642')
        self.assertIsNone(invoice_identity('invoice.pdf'))

    def test_existing_verified_job_invoice_prevents_a_second_copy(self):
        class FakeConnection:
            requested = ''
            def call(inner, path):
                inner.requested = path
                return [{
                    'id': 'a4600000-0000-4000-8000-000000000001',
                    'title': 'Xero invoice INV-1642', 'source': 'xero',
                    'published_at': '2026-09-28T00:00:00Z',
                }]

        connection = FakeConnection()
        found = published_invoice_for_job(connection, self.manifest['job_id'], 'Invoice INV-1642.pdf')

        self.assertEqual(found['source'], 'xero')
        self.assertIn('job_id=eq.' + self.manifest['job_id'], connection.requested)
        self.assertIn('kind=eq.invoice', connection.requested)

    def test_prepare_only_is_repeatable_without_upload(self):
        self.image()
        first = process_job(self.folder)
        second = process_job(self.folder)
        self.assertEqual(first, second)
        self.assertEqual(next(iter(second.values()))['status'], 'prepared')
        self.assertEqual(len(list((self.folder / '.psi-prepared' / 'Workshop photos').glob('*.jpg'))), 2)

    def test_workshop_only_files_wait_for_an_owner_approved_account_claim(self):
        workshop_manifest = {
            'schema': 2, 'owner_type': 'workshop', 'project_ref': 'test',
            'job_id': self.manifest['job_id'],
            'workshop_contact_id': 'a4400000-0000-4000-8000-000000000001',
            'workshop_vehicle_id': 'a4500000-0000-4000-8000-000000000001',
            'registration': 'ABC123', 'reference': 'PSI-PHONE-TEST', 'job_date': '2026-09-08',
        }
        (self.folder / 'psi-job.json').write_text(json.dumps(workshop_manifest))
        self.image()
        result = process_job(self.folder)
        self.assertEqual(next(iter(result.values()))['status'], 'waiting_for_customer_account')
        self.assertTrue((self.folder / '.psi-prepared' / 'Workshop photos').is_dir())

    def test_all_waiting_categories_are_prepared_once_and_not_retried(self):
        workshop_manifest = {
            'schema': 2, 'owner_type': 'workshop', 'project_ref': 'test',
            'job_id': self.manifest['job_id'],
            'workshop_contact_id': 'a4400000-0000-4000-8000-000000000001',
            'workshop_vehicle_id': 'a4500000-0000-4000-8000-000000000001',
            'registration': 'ABC123', 'reference': 'PSI-PHONE-TEST', 'job_date': '2026-09-08',
        }
        (self.folder / 'psi-job.json').write_text(json.dumps(workshop_manifest))
        fixtures = {
            'Service & repair history': ('service.txt', b'Full service completed.'),
            'Recommended work': ('recommendation.txt', b'Replace rear pads.'),
            'Dyno results & graphs': ('dyno.pdf', b'%PDF-1.7\nDyno\n%%EOF'),
            'Invoice archive': ('invoice.pdf', b'%PDF-1.7\nInvoice\n%%EOF'),
            "Documents + DTC's": ('scan.pdf', b'%PDF-1.7\nDTC\n%%EOF'),
        }
        for category, (name, content) in fixtures.items():
            category_folder = self.folder / category
            category_folder.mkdir()
            path = category_folder / name
            path.write_bytes(content)
            os.utime(path, (time.time() - 10, time.time() - 10))
        self.image('Workshop photos')

        first = process_job(self.folder)
        with patch('psi_uploads.prepare_file', wraps=prepare_file) as prepare:
            second = process_job(self.folder)

        self.assertEqual(len(first), 6)
        self.assertTrue(all(item['status'] == 'waiting_for_customer_account' for item in first.values()))
        self.assertEqual(first, second)
        self.assertEqual(prepare.call_count, 0)
        self.assertTrue(all('source_size' in item and 'source_mtime_ns' in item for item in second.values()))

    def test_dyno_image_requires_review(self):
        self.image('dyno')
        result = process_job(self.folder)
        self.assertEqual(next(iter(result.values()))['status'], 'needs_review')
        self.assertFalse((self.folder / '.psi-prepared').exists())

    def test_in_progress_transfer_is_skipped(self):
        path = self.image()
        os.utime(path, None)
        self.assertEqual(process_job(self.folder), {})

    def test_names_cannot_replace_manifest(self):
        (self.folder / 'psi-job.json').unlink()
        with self.assertRaises(FileNotFoundError):
            process_job(self.folder)

    def test_downloaded_manifest_creates_verified_category_folders(self):
        source = self.folder / 'downloaded.json'
        source.write_text(json.dumps(self.manifest))
        root = self.folder / 'uploads'
        job = create_job_folder(root, source)
        self.assertEqual(job.name, 'ABC123')
        self.assertEqual(json.loads((job / 'psi-job.json').read_text()), self.manifest)
        self.assertEqual(set(path.name for path in job.iterdir() if path.is_dir()), set((
            'Service & repair history', 'Recommended work', 'Dyno results & graphs',
            'Invoice archive', 'Workshop photos', "Documents + DTC's",
        )))
        self.assertEqual(create_job_folder(root, source), job)

    def test_legacy_photo_folders_consolidate_without_duplicates_or_reupload(self):
        source = self.folder / 'downloaded.json'
        source.write_text(json.dumps(self.manifest))
        root = self.folder / 'uploads'
        legacy = root / 'PSI-TEST-ABC123'
        (legacy / 'before').mkdir(parents=True)
        (legacy / 'after').mkdir()
        (legacy / 'psi-job.json').write_text(json.dumps(self.manifest))
        before = legacy / 'before' / 'car.jpg'
        after = legacy / 'after' / 'car.jpg'
        before.write_bytes(b'before')
        after.write_bytes(b'after')
        digest = hashlib.sha256(before.read_bytes()).hexdigest()
        (legacy / '.psi-upload-status.json').write_text(json.dumps({
            'before\\car.jpg': {'key': f'pc:{self.manifest["job_id"]}:before:{digest}', 'status': 'uploaded'},
        }))

        job = create_job_folder(root, source)

        self.assertFalse((job / 'before').exists())
        self.assertFalse((job / 'after').exists())
        photos = list((job / 'Workshop photos').iterdir())
        self.assertEqual({p.read_bytes() for p in photos}, {b'before', b'after'})
        before_path = next(p for p in photos if p.read_bytes() == b'before')
        state = json.loads((job / '.psi-upload-status.json').read_text())
        self.assertEqual(state[str(before_path.relative_to(job))]['status'], 'uploaded')

    def test_legacy_category_folders_migrate_without_duplicates_or_reupload(self):
        source = self.folder / 'downloaded.json'
        source.write_text(json.dumps(self.manifest))
        root = self.folder / 'uploads'
        legacy = root / 'PSI-TEST-ABC123'
        (legacy / 'documents').mkdir(parents=True)
        (legacy / 'invoices').mkdir()
        (legacy / 'psi-job.json').write_text(json.dumps(self.manifest))
        document = legacy / 'documents' / 'scan.pdf'
        invoice = legacy / 'invoices' / 'invoice.pdf'
        document.write_bytes(b'%PDF-1.7\nDTC\n%%EOF')
        invoice.write_bytes(b'%PDF-1.7\nInvoice\n%%EOF')
        digest = hashlib.sha256(document.read_bytes()).hexdigest()
        (legacy / '.psi-upload-status.json').write_text(json.dumps({
            'documents\\scan.pdf': {'key': f'pc:{self.manifest["job_id"]}:documents:{digest}', 'status': 'uploaded'},
        }))

        job = create_job_folder(root, source)

        self.assertFalse((job / 'documents').exists())
        self.assertFalse((job / 'invoices').exists())
        self.assertTrue((job / "Documents + DTC's" / 'scan.pdf').is_file())
        self.assertTrue((job / 'Invoice archive' / 'invoice.pdf').is_file())
        state = json.loads((job / '.psi-upload-status.json').read_text())
        self.assertEqual(state["Documents + DTC's\\scan.pdf"]['status'], 'uploaded')

    def test_verified_identity_metadata_names_and_renames_the_job_folder(self):
        source = self.folder / 'downloaded.json'
        source.write_text(json.dumps(self.manifest))
        root = self.folder / 'named-uploads'
        old_folder = create_job_folder(root, source)
        named = {
            **self.manifest,
            'customer_name': 'Tyrone Brown', 'vehicle_year': 2011,
            'vehicle_make': 'Porsche', 'vehicle_model': 'Cayenne',
        }
        source.write_text(json.dumps(named))
        renamed = create_job_folder(root, source)
        self.assertEqual(renamed.parent.name, 'TYRONE BROWN')
        self.assertEqual(
            renamed.name,
            '2011 PORSCHE CAYENNE - ABC123',
        )
        self.assertFalse(old_folder.exists())
        self.assertEqual(json.loads((renamed / 'psi-job.json').read_text()), named)

    def test_folder_label_removes_windows_path_characters(self):
        named = {
            **self.manifest,
            'customer_name': 'Customer / Name', 'vehicle_year': 2020,
            'vehicle_make': 'Ford', 'vehicle_model': 'Ranger: Wildtrak',
        }
        label = folder_label_for(named)
        self.assertNotRegex(label, r'[<>:"/\\|?*]')
        self.assertIn('RANGER- WILDTRAK', label)

    def test_manifest_cannot_replace_another_job_folder(self):
        source = self.folder / 'downloaded.json'
        source.write_text(json.dumps(self.manifest))
        root = self.folder / 'uploads'
        job = create_job_folder(root, source)
        changed = {**self.manifest, 'reference': 'UNVERIFIED-CHANGE'}
        source.write_text(json.dumps(changed))
        with self.assertRaisesRegex(ValueError, 'different PSI job'):
            create_job_folder(root, source)

    def test_claimed_workshop_folder_upgrades_to_app_manifest(self):
        source = self.folder / 'downloaded.json'
        workshop_manifest = {
            'schema': 2, 'owner_type': 'workshop', 'project_ref': 'test',
            'job_id': self.manifest['job_id'],
            'workshop_contact_id': 'a4400000-0000-4000-8000-000000000001',
            'workshop_vehicle_id': 'a4500000-0000-4000-8000-000000000001',
            'registration': self.manifest['registration'], 'reference': self.manifest['reference'],
            'job_date': self.manifest['job_date'],
            'customer_name': 'Dyan Dsouza', 'vehicle_year': 2005,
            'vehicle_make': 'Holden', 'vehicle_model': 'VZ SS',
        }
        app_manifest = {
            **self.manifest,
            'customer_name': "Dyan D'Souza", 'vehicle_year': 2005,
            'vehicle_make': 'Holden', 'vehicle_model': 'VZ SS',
        }
        source.write_text(json.dumps(workshop_manifest))
        root = self.folder / 'claimed-uploads'
        folder = create_job_folder(root, source)
        source.write_text(json.dumps(app_manifest))
        claimed = create_job_folder(root, source)
        self.assertEqual(folder, claimed)
        self.assertEqual(claimed.parent.name, 'DYAN DSOUZA')
        self.assertEqual(json.loads((claimed / 'psi-job.json').read_text()), app_manifest)
        marker = json.loads((claimed.parent / '.psi-customer-folder.json').read_text())
        self.assertEqual(marker['customer_id'], self.manifest['customer_id'])
        self.assertNotIn('workshop_contact_id', marker)

    def test_verified_retry_clears_stale_folder_review_error(self):
        state_path = self.folder / '.psi-upload-status.json'
        state_path.write_text(json.dumps({
            'status': 'needs_review',
            'error': 'Job, customer or vehicle does not match the server',
        }))

        state = process_job(self.folder)

        self.assertNotIn('status', state)
        self.assertNotIn('error', state)
        self.assertEqual(json.loads(state_path.read_text()), {})

    def test_mismatched_server_owner_environment_and_date_rejected(self):
        manifest = self.manifest
        class FakeConnection:
            url = 'https://test.supabase.co'
            def call(self, path):
                return [{**manifest, 'customer_id': 'a4100000-0000-4000-8000-000000000002'}]
        with self.assertRaisesRegex(ValueError, 'does not match'):
            manifest_for(self.folder, FakeConnection())
        FakeConnection.url = 'https://another.supabase.co'
        with self.assertRaisesRegex(ValueError, 'different PSI environment'):
            manifest_for(self.folder, FakeConnection())
        FakeConnection.url = 'https://test.supabase.co'
        FakeConnection.call = lambda self, path: [{**manifest, 'job_date': '2026-09-09'}]
        with self.assertRaisesRegex(ValueError, 'does not match'):
            manifest_for(self.folder, FakeConnection())

    def test_service_keys_and_non_supabase_destination_rejected(self):
        with self.assertRaises(ValueError):
            Connection('https://test.supabase.co', 'sb_secret_never-store-this')
        with self.assertRaises(ValueError):
            Connection('https://example.com', 'sb_publishable_test')
        with self.assertRaises(ValueError):
            Connection('http://test.supabase.co', 'sb_publishable_test')

    def test_rate_limited_login_can_use_recent_unused_email_code(self):
        class FakeConnection(Connection):
            def __init__(inner):
                inner.calls = []
                inner.token = inner.refresh = ''
                inner.expires = 0
                inner.session_store = None
                inner.verified_jobs = {}
            def call(inner, path, method='GET', data=None, **kwargs):
                inner.calls.append((path, data))
                if path == '/auth/v1/otp':
                    raise RequestFailure(429)
                if path == '/auth/v1/verify':
                    return {'access_token': 'email-token', 'refresh_token': 'email-refresh'}
                if path == '/auth/v1/user':
                    return {'id': 'staff-id', 'factors': [{'id': 'factor-id', 'factor_type': 'totp', 'status': 'verified'}]}
                if path.endswith('/challenge'):
                    return {'id': 'challenge-id'}
                if path.endswith('/verify'):
                    return {'access_token': 'mfa-token', 'refresh_token': 'mfa-refresh'}
                raise AssertionError(path)
            def set_session(inner, session):
                inner.token = session['access_token']
                inner.refresh = session['refresh_token']
            def validate_staff(inner):
                inner.user_id = 'staff-id'
        connection = FakeConnection()
        with patch('psi_uploads.getpass.getpass', side_effect=('123456', '654321')) as get_code:
            connection.login('staff@example.invalid')
        verification = next(data for path, data in connection.calls if path == '/auth/v1/verify')
        self.assertEqual(verification['token'], '123456')
        self.assertEqual(connection.token, 'mfa-token')
        self.assertIn('staff@example.invalid', get_code.call_args_list[0].args[0])
        self.assertIn('typing is hidden', get_code.call_args_list[0].args[0])

    def test_rate_limited_login_without_recent_code_is_actionable(self):
        class FakeConnection(Connection):
            def call(inner, path, *args, **kwargs):
                raise RequestFailure(429)
        connection = FakeConnection('https://test.supabase.co', 'sb_publishable_test')
        with patch('psi_uploads.getpass.getpass', return_value=''):
            with self.assertRaisesRegex(RuntimeError, 'temporarily limited'):
                connection.login('staff@example.invalid')

    def test_interrupted_upload_only_resumes_identical_or_missing_objects(self):
        class FakeStorage:
            def __init__(self, existing=None, status=404):
                self.existing, self.status, self.uploads = existing, status, []
            def call(self, path, method='GET', **kwargs):
                if method == 'POST':
                    self.uploads.append(kwargs['binary'])
                    return
                if self.existing is None:
                    raise RequestFailure(self.status)
                return self.existing
        same = FakeStorage(b'photo')
        ensure_object(same, 'verified/path', b'photo', 'image/jpeg')
        self.assertEqual(same.uploads, [])
        missing = FakeStorage()
        ensure_object(missing, 'verified/path', b'photo', 'image/jpeg')
        self.assertEqual(missing.uploads, [b'photo'])
        wrong = FakeStorage(b'another car')
        with self.assertRaisesRegex(ValueError, 'different contents'):
            ensure_object(wrong, 'verified/path', b'photo', 'image/jpeg')
        self.assertEqual(wrong.uploads, [])
        denied = FakeStorage(status=403)
        with self.assertRaises(RequestFailure):
            ensure_object(denied, 'verified/path', b'photo', 'image/jpeg')
        self.assertEqual(denied.uploads, [])

    @unittest.skipUnless(os.name == 'nt', 'Windows DPAPI is required')
    def test_remembered_session_is_encrypted_and_round_trips_for_windows_user(self):
        path = self.folder / 'session.dpapi'
        store = SessionStore(path)
        store.save('refresh-token-test-value')
        self.assertNotIn(b'refresh-token-test-value', path.read_bytes())
        self.assertEqual(store.load(), 'refresh-token-test-value')
        store.clear()
        self.assertFalse(path.exists())

    def test_restore_keeps_refresh_token_after_temporary_service_failure(self):
        class FakeStore:
            cleared = False
            def load(inner):
                return 'protected-refresh-token'
            def clear(inner):
                inner.cleared = True

        store = FakeStore()
        connection = Connection('https://test.supabase.co', 'sb_publishable_test', store)
        connection.call = lambda *_args, **_kwargs: (_ for _ in ()).throw(RequestFailure(503))

        with self.assertRaises(RequestFailure):
            connection.restore()
        self.assertFalse(store.cleared)

    def test_restore_clears_refresh_token_after_real_authentication_failure(self):
        class FakeStore:
            cleared = False
            def load(inner):
                return 'invalid-refresh-token'
            def clear(inner):
                inner.cleared = True

        store = FakeStore()
        connection = Connection('https://test.supabase.co', 'sb_publishable_test', store)
        connection.call = lambda *_args, **_kwargs: (_ for _ in ()).throw(RequestFailure(401))

        self.assertFalse(connection.restore())
        self.assertTrue(store.cleared)

    def test_recent_server_jobs_create_idempotent_verified_folders(self):
        job = {
            'id': self.manifest['job_id'], 'customer_id': self.manifest['customer_id'],
            'vehicle_id': self.manifest['vehicle_id'], 'reference': self.manifest['reference'],
            'title': 'Service', 'job_date': self.manifest['job_date'],
        }
        class FakeConnection:
            url = 'https://test.supabase.co'
            def call(inner, path, *args, **kwargs):
                if path.startswith('/rest/v1/workshop_jobs'):
                    return [job]
                if path.startswith('/rest/v1/workshop_vehicles'):
                    return []
                if path.startswith('/rest/v1/workshop_contacts'):
                    return []
                if path.startswith('/rest/v1/customer_profiles'):
                    return [{'user_id': self.manifest['customer_id'], 'first_name': 'Test',
                             'last_name': 'Customer', 'email': 'customer@example.invalid'}]
                return [{'id': self.manifest['vehicle_id'], 'customer_id': self.manifest['customer_id'],
                         'registration': self.manifest['registration'], 'year': 2020,
                         'make': 'Ford', 'model': 'Mustang', 'archived_at': None}]
        root = self.folder / 'uploads'
        root.mkdir()
        first, errors = sync_job_folders(root, FakeConnection())
        second, repeated_errors = sync_job_folders(root, FakeConnection())
        self.assertEqual(errors + repeated_errors, [])
        self.assertEqual(first, second)
        self.assertEqual(first[0].parent.name, 'TEST CUSTOMER')
        self.assertEqual(first[0].name, '2020 FORD MUSTANG - ABC123')
        self.assertTrue((first[0] / 'Dyno results & graphs').is_dir())

    def test_one_customer_folder_groups_multiple_vehicle_jobs_for_upload(self):
        root = self.folder / 'grouped-jobs'
        first_manifest = {
            **self.manifest, 'customer_name': 'Antonio Nesci', 'vehicle_year': 1963,
            'vehicle_make': 'Chevrolet', 'vehicle_model': 'Impala', 'registration': '9573-H3',
        }
        second_manifest = {
            **self.manifest, 'job_id': 'a4300000-0000-4000-8000-000000000002',
            'vehicle_id': 'a4200000-0000-4000-8000-000000000002', 'reference': 'PSI-PHONE-MONARO',
            'customer_name': 'Antonio Nesci', 'vehicle_year': 2004, 'vehicle_make': 'Holden',
            'vehicle_model': 'Monaro', 'registration': 'RBJ575',
        }

        source = self.folder / 'grouped.json'
        source.write_text(json.dumps(first_manifest))
        first = create_job_folder(root, source)
        source.write_text(json.dumps(second_manifest))
        second = create_job_folder(root, source)
        jobs, review = local_folder_scan(root)

        self.assertEqual(first.parent, second.parent)
        self.assertEqual(first.parent.name, 'ANTONIO NESCI')
        self.assertEqual(first.name, '1963 CHEVROLET IMPALA - 9573-H3')
        self.assertEqual(second.name, '2004 HOLDEN MONARO - RBJ575')
        self.assertEqual(set(jobs), {first, second})
        self.assertEqual(review, [])
        for job in jobs:
            self.assertTrue((job / 'Workshop photos').is_dir())
            self.assertTrue((job / "Documents + DTC's").is_dir())

    def test_old_view_only_index_is_removed_only_when_it_has_no_user_files(self):
        root = self.folder / 'old-index'
        vehicle = root / '00 CUSTOMER VEHICLES - VIEW ONLY' / 'TEST CUSTOMER' / '2020 FORD MUSTANG - ABC123'
        vehicle.mkdir(parents=True)
        index = root / '00 CUSTOMER VEHICLES - VIEW ONLY'
        (index / 'psi-vehicle-index.json').write_text(json.dumps({
            'schema': 1, 'project_ref': 'test', 'purpose': 'customer_vehicle_index',
        }))
        (index / 'READ ME.txt').write_text('Generated index')
        (vehicle.parent / 'psi-customer.json').write_text('{}')
        (vehicle / 'psi-vehicle.json').write_text('{}')
        self.assertTrue(_remove_legacy_vehicle_index(root))
        self.assertFalse(index.exists())

        vehicle.mkdir(parents=True)
        (index / 'psi-vehicle-index.json').write_text(json.dumps({
            'schema': 1, 'project_ref': 'test', 'purpose': 'customer_vehicle_index',
        }))
        (vehicle.parent / 'psi-customer.json').write_text('{}')
        (vehicle / 'psi-vehicle.json').write_text('{}')
        (vehicle / 'customer-file.txt').write_text('preserve me')
        with self.assertRaisesRegex(ValueError, 'user file'):
            _remove_legacy_vehicle_index(root)
        self.assertEqual((vehicle / 'customer-file.txt').read_text(), 'preserve me')

    def test_phone_job_uses_existing_vehicle_and_staff_identity(self):
        class FakeConnection:
            url = 'https://test.supabase.co'
            user_id = 'a4000000-0000-4000-8000-000000000001'
            posted = None
            verified_jobs = {}
            def call(inner, path, method='GET', data=None, **kwargs):
                if path.startswith('/rest/v1/customer_vehicles?select=id'):
                    return [{'id': self.manifest['vehicle_id'], 'customer_id': self.manifest['customer_id'],
                             'registration': 'ABC123', 'year': 2020, 'make': 'Ford', 'model': 'Mustang',
                             'archived_at': None}]
                if path.startswith('/rest/v1/customer_profiles'):
                    return [{'user_id': self.manifest['customer_id'], 'first_name': 'Test', 'last_name': 'Customer',
                             'email': 'customer@example.invalid'}]
                if path.startswith('/rest/v1/workshop_vehicles'):
                    return []
                if method == 'POST':
                    inner.posted = data
                    return [{**data, 'id': self.manifest['job_id']}]
                return [{'id': self.manifest['vehicle_id'], 'customer_id': self.manifest['customer_id'],
                         'registration': 'ABC123', 'archived_at': None}]
        answers = iter(('abc 123', '1', '15/09/2026', 'service', 'Phone service'))
        connection = FakeConnection()
        root = self.folder / 'phone'
        folder = create_manual_job(root, connection, lambda _prompt: next(answers))
        self.assertEqual(connection.posted['created_by'], connection.user_id)
        self.assertEqual(connection.posted['title'], 'Phone service')
        self.assertTrue(connection.posted['reference'].startswith('PSI-PHONE-20260915-'))
        self.assertTrue((folder / 'psi-job.json').is_file())
        self.assertEqual(folder.parent.name, 'TEST CUSTOMER')
        self.assertEqual(folder.name, '2020 FORD MUSTANG - ABC123')
        self.assertIn('PSI-PHONE-', manifest_for(folder)['reference'])

    def test_manual_job_date_accepts_australian_iso_and_past_formats(self):
        self.assertEqual(_parse_job_date('23/09/2026'), '2026-09-23')
        self.assertEqual(_parse_job_date('23-09-2026'), '2026-09-23')
        self.assertEqual(_parse_job_date('2026-09-23'), '2026-09-23')
        self.assertEqual(_parse_job_date('', date(2026, 9, 24)), '2026-09-24')
        with self.assertRaisesRegex(ValueError, 'DD/MM/YYYY'):
            _parse_job_date('09/23/2026')

    def test_manual_job_type_offers_three_numbered_and_word_choices(self):
        self.assertEqual(_parse_job_type(''), ('service', 'Service'))
        self.assertEqual(_parse_job_type('1'), ('service', 'Service'))
        self.assertEqual(_parse_job_type('2'), ('dyno', 'Dyno tuning'))
        self.assertEqual(_parse_job_type('3'), ('upgrades_repairs', 'Upgrades & Repairs'))
        self.assertEqual(_parse_job_type('UPGRADE'), ('upgrades_repairs', 'Upgrades & Repairs'))
        self.assertEqual(_parse_job_type('upgrades and repairs'), ('upgrades_repairs', 'Upgrades & Repairs'))
        self.assertEqual(_parse_job_type('1+2'), ('service+dyno', 'Service + Dyno tuning'))
        self.assertEqual(
            _parse_job_type('1 + 2 + 3'),
            ('service+dyno+upgrades_repairs', 'Service + Dyno tuning + Upgrades & Repairs'),
        )
        with self.assertRaisesRegex(ValueError, '1, 2, 3'):
            _parse_job_type('other')

    def test_recommended_work_text_note_creates_one_customer_record(self):
        (self.folder / 'Recommended work').mkdir()
        note = self.folder / 'Recommended work' / 'Rear brakes.txt'
        note.write_text('Inspect rear pads at next service.', encoding='utf-8')
        os.utime(note, (time.time() - 10, time.time() - 10))

        class FakeConnection:
            url = 'https://test.supabase.co'
            user_id = 'a4000000-0000-4000-8000-000000000001'
            verified_jobs = {self.manifest['job_id']: self.manifest}
            posts = []
            def call(inner, path, method='GET', data=None, **kwargs):
                if path == '/rest/v1/recommended_work' and method == 'POST':
                    inner.posts.append(data)
                    return [{**data, 'id': 'a4600000-0000-4000-8000-000000000001'}]
                raise AssertionError(path)

        connection = FakeConnection()
        first = process_job(self.folder, connection)
        second = process_job(self.folder, connection)

        self.assertEqual(len(connection.posts), 1)
        self.assertEqual(connection.posts[0]['title'], 'Rear brakes')
        self.assertEqual(connection.posts[0]['status'], 'recommended')
        self.assertEqual(first, second)
        self.assertEqual(first['Recommended work\\Rear brakes.txt']['status'], 'uploaded')

    def test_phone_job_back_revisits_previous_prompt_before_one_write(self):
        class FakeConnection:
            url = 'https://test.supabase.co'
            user_id = 'a4000000-0000-4000-8000-000000000001'
            verified_jobs = {}
            posts = []
            def call(inner, path, method='GET', data=None, **kwargs):
                if path.startswith('/rest/v1/customer_vehicles?select=id'):
                    return [{'id': self.manifest['vehicle_id'], 'customer_id': self.manifest['customer_id'],
                             'registration': 'ABC123', 'year': 2020, 'make': 'Ford', 'model': 'Mustang',
                             'archived_at': None}]
                if path.startswith('/rest/v1/customer_profiles'):
                    return [{'user_id': self.manifest['customer_id'], 'first_name': 'Test', 'last_name': 'Customer',
                             'email': 'customer@example.invalid'}]
                if path.startswith('/rest/v1/workshop_vehicles'):
                    return []
                if method == 'POST':
                    inner.posts.append(data)
                    return [{**data, 'id': self.manifest['job_id']}]
                return [{'id': self.manifest['vehicle_id'], 'customer_id': self.manifest['customer_id'],
                         'registration': 'ABC123', 'archived_at': None}]
        answers = iter(('abc123', '1', '15/09/2026', 'back', '14/09/2026', 'dyno', 'Corrected job'))
        connection = FakeConnection()
        create_manual_job(self.folder / 'back-job', connection, lambda _prompt: next(answers))
        self.assertEqual(len(connection.posts), 1)
        self.assertEqual(connection.posts[0]['job_date'], '2026-09-14')
        self.assertEqual(connection.posts[0]['title'], 'Corrected job')

    def test_back_at_registration_returns_to_menu_without_server_calls(self):
        class NoCalls:
            def call(self, *_args, **_kwargs):
                raise AssertionError('No server call should occur')
        with self.assertRaises(_ReturnToMenu):
            create_manual_job(self.folder / 'cancelled-job', NoCalls(), lambda _prompt: 'back')

    def test_phone_job_can_create_workshop_only_customer_without_an_account(self):
        workshop_contact_id = 'a4400000-0000-4000-8000-000000000001'
        workshop_vehicle_id = 'a4500000-0000-4000-8000-000000000001'
        class FakeConnection:
            url = 'https://test.supabase.co'
            user_id = 'a4000000-0000-4000-8000-000000000001'
            rpc_payload = None
            verified_jobs = {}
            def call(inner, path, method='GET', data=None, **kwargs):
                if path.startswith('/rest/v1/customer_vehicles') or path.startswith('/rest/v1/workshop_vehicles'):
                    return []
                if path.startswith('/rest/v1/customer_profiles') or path.startswith('/rest/v1/workshop_contacts'):
                    return []
                if path == '/rest/v1/rpc/create_workshop_only_job' and method == 'POST':
                    inner.rpc_payload = data
                    return [{
                        'id': self.manifest['job_id'], 'customer_id': None, 'vehicle_id': None,
                        'workshop_contact_id': workshop_contact_id, 'workshop_vehicle_id': workshop_vehicle_id,
                        'reference': 'PSI-PHONE-20260915-1234ABCD', 'title': data['p_title'],
                        'job_date': data['p_job_date'],
                    }]
                raise AssertionError(path)
        answers = iter((
            '2fc 2bj', '2', 'Phone Customer', '0400 000 000', 'phone@example.com',
            '2018', 'Toyota', '86', '2026-09-15', 'dyno', 'Phone dyno booking',
        ))
        connection = FakeConnection()
        root = self.folder / 'workshop-only'
        folder = create_manual_job(root, connection, lambda _prompt: next(answers))
        self.assertEqual(connection.rpc_payload['p_display_name'], 'Phone Customer')
        self.assertEqual(connection.rpc_payload['p_registration'], '2FC2BJ')
        manifest = json.loads((folder / 'psi-job.json').read_text())
        self.assertEqual(manifest['schema'], 2)
        self.assertEqual(manifest['owner_type'], 'workshop')
        self.assertEqual(manifest['workshop_contact_id'], workshop_contact_id)
        self.assertEqual(folder.parent.name, 'PHONE CUSTOMER')
        self.assertEqual(
            folder.name,
            '2018 TOYOTA 86 - 2FC2BJ',
        )

    def test_new_registration_reuses_exact_existing_workshop_customer(self):
        contact_id = 'a4400000-0000-4000-8000-000000000010'
        vehicle_id = 'a4500000-0000-4000-8000-000000000010'

        class FakeConnection:
            url = 'https://test.supabase.co'
            user_id = 'a4000000-0000-4000-8000-000000000001'
            verified_jobs = {}
            vehicle_post = None
            rpc_payload = None

            def call(inner, path, method='GET', data=None, **kwargs):
                if path.startswith('/rest/v1/customer_vehicles?select=id'):
                    return []
                if path.startswith('/rest/v1/workshop_vehicles?select=id'):
                    return []
                if path.startswith('/rest/v1/customer_profiles?select=user_id,first_name,last_name,email,mobile'):
                    return []
                if path.startswith('/rest/v1/workshop_contacts?select=id,display_name,email,mobile,status&status=eq.active'):
                    return [{
                        'id': contact_id, 'display_name': 'BEN LAUGHTON',
                        'email': 'benlaughton67@gmail.com', 'mobile': '0490 119 298', 'status': 'active',
                    }]
                if path == '/rest/v1/workshop_vehicles' and method == 'POST':
                    inner.vehicle_post = data
                    return [{**data, 'id': vehicle_id, 'status': 'active'}]
                if path == '/rest/v1/rpc/create_workshop_only_job' and method == 'POST':
                    inner.rpc_payload = data
                    return [{
                        'id': self.manifest['job_id'], 'customer_id': None, 'vehicle_id': None,
                        'workshop_contact_id': contact_id, 'workshop_vehicle_id': vehicle_id,
                        'reference': 'PSI-PHONE-20261001-1234ABCD', 'title': data['p_title'],
                        'job_date': data['p_job_date'],
                    }]
                raise AssertionError(path)

        answers = iter((
            'lyn 73', '2', 'Ben Laughton', '0490119298', 'benlaughton67@gmail.com',
            '2013', 'Jeep', 'Grand Cherokee', '01/10/2026', '3', 'Jeep repairs',
        ))
        connection = FakeConnection()
        folder = create_manual_job(self.folder / 'existing-contact', connection, lambda _prompt: next(answers))

        self.assertEqual(connection.vehicle_post['workshop_contact_id'], contact_id)
        self.assertEqual(connection.rpc_payload['p_existing_workshop_vehicle_id'], vehicle_id)
        self.assertIsNone(connection.rpc_payload['p_display_name'])
        self.assertEqual(folder.parent.name, 'BEN LAUGHTON')

    def test_new_registration_reuses_exact_existing_app_customer(self):
        customer_id = 'a4100000-0000-4000-8000-000000000010'
        vehicle_id = 'a4200000-0000-4000-8000-000000000010'

        class FakeConnection:
            url = 'https://test.supabase.co'
            user_id = 'a4000000-0000-4000-8000-000000000001'
            verified_jobs = {}
            vehicle_post = None

            def call(inner, path, method='GET', data=None, **kwargs):
                if path.startswith('/rest/v1/customer_vehicles?select=id'):
                    return []
                if path.startswith('/rest/v1/workshop_vehicles?select=id'):
                    return []
                if path.startswith('/rest/v1/customer_profiles?select=user_id,first_name,last_name,email,mobile'):
                    return [{
                        'user_id': customer_id, 'first_name': 'Ben', 'last_name': 'Laughton',
                        'email': 'benlaughton67@gmail.com', 'mobile': '0490 119 298', 'account_state': 'active',
                    }]
                if path.startswith('/rest/v1/workshop_contacts?select=id,display_name,email,mobile,status&status=eq.active'):
                    return []
                if path == '/rest/v1/customer_vehicles' and method == 'POST':
                    inner.vehicle_post = data
                    return [{**data, 'id': vehicle_id, 'archived_at': None}]
                if path.startswith('/rest/v1/workshop_jobs?') and method == 'GET':
                    return []
                if path == '/rest/v1/workshop_jobs' and method == 'POST':
                    return [{**data, 'id': self.manifest['job_id']}]
                raise AssertionError(path)

        answers = iter((
            'lyn 73', '2', 'Ben Laughton', '0490119298', 'benlaughton67@gmail.com',
            '2013', 'Jeep', 'Grand Cherokee', '01/10/2026', '3', 'Jeep repairs',
        ))
        connection = FakeConnection()
        folder = create_manual_job(self.folder / 'existing-app', connection, lambda _prompt: next(answers))

        self.assertEqual(connection.vehicle_post['customer_id'], customer_id)
        manifest = json.loads((folder / 'psi-job.json').read_text())
        self.assertEqual(manifest['schema'], 1)
        self.assertEqual(manifest['customer_id'], customer_id)
        self.assertEqual(folder.parent.name, 'BEN LAUGHTON')

    def test_new_registration_can_find_existing_customer_by_partial_name(self):
        customer_id = 'a4100000-0000-4000-8000-000000000020'
        vehicle_id = 'a4200000-0000-4000-8000-000000000020'

        class FakeConnection:
            url = 'https://test.supabase.co'
            user_id = 'a4000000-0000-4000-8000-000000000001'
            verified_jobs = {}
            vehicle_post = None

            def call(inner, path, method='GET', data=None, **kwargs):
                if path.startswith('/rest/v1/customer_vehicles?select=id'):
                    return []
                if path.startswith('/rest/v1/workshop_vehicles?select=id'):
                    return []
                if path.startswith('/rest/v1/customer_profiles?select=user_id,first_name,last_name,email,mobile'):
                    return [{
                        'user_id': customer_id, 'first_name': 'Ben', 'last_name': 'Laughton',
                        'email': 'benlaughton67@gmail.com', 'mobile': '0490 119 298',
                        'account_state': 'active',
                    }]
                if path.startswith('/rest/v1/workshop_contacts?select=id,display_name,email,mobile,status'):
                    return []
                if path == '/rest/v1/customer_vehicles' and method == 'POST':
                    inner.vehicle_post = data
                    return [{**data, 'id': vehicle_id, 'archived_at': None}]
                if path.startswith('/rest/v1/workshop_jobs?') and method == 'GET':
                    return []
                if path == '/rest/v1/workshop_jobs' and method == 'POST':
                    return [{**data, 'id': self.manifest['job_id']}]
                raise AssertionError(path)

        answers = iter((
            'lyn 73', '1', 'ben laug', '1', '2013', 'Jeep', 'Grand Cherokee',
            '01/10/2026', '3', 'Jeep repairs',
        ))
        connection = FakeConnection()
        folder = create_manual_job(self.folder / 'customer-search', connection, lambda _prompt: next(answers))

        self.assertEqual(connection.vehicle_post['customer_id'], customer_id)
        manifest = json.loads((folder / 'psi-job.json').read_text())
        self.assertEqual(manifest['customer_id'], customer_id)
        self.assertEqual(folder.parent.name, 'BEN LAUGHTON')

    def test_verified_sync_can_repair_workshop_identity_without_losing_files(self):
        root = self.folder / 'repair-root'
        old_manifest = {
            'schema': 2, 'owner_type': 'workshop', 'project_ref': 'test',
            'job_id': 'a4300000-0000-4000-8000-000000000099',
            'workshop_contact_id': 'a4400000-0000-4000-8000-000000000099',
            'workshop_vehicle_id': 'a4500000-0000-4000-8000-000000000099',
            'registration': 'LYN73', 'reference': 'PSI-PHONE-REPAIR', 'job_date': '2026-10-01',
            'customer_name': 'BEN LAUGHTON', 'vehicle_year': 2013,
            'vehicle_make': 'JEEP', 'vehicle_model': 'GRAND CHEROKEE',
        }
        repaired_manifest = {
            **old_manifest,
            'workshop_contact_id': 'a4400000-0000-4000-8000-000000000010',
            'workshop_vehicle_id': 'a4500000-0000-4000-8000-000000000010',
        }
        canonical_manifest = {
            **repaired_manifest,
            'job_id': 'a4300000-0000-4000-8000-000000000010',
            'workshop_vehicle_id': 'a4500000-0000-4000-8000-000000000011',
            'registration': 'ZPM826', 'reference': 'PSI-PHONE-CANONICAL', 'job_date': '2026-09-30',
            'vehicle_year': 2011, 'vehicle_make': 'HOLDEN', 'vehicle_model': 'VE SV6 WAGON',
        }
        canonical = create_folder_from_manifest(root, canonical_manifest)
        folder = create_folder_from_manifest(root, old_manifest)
        customer_file = folder / 'Workshop photos' / 'keep.jpg'
        customer_file.write_bytes(b'keep this exact file')

        with self.assertRaisesRegex(ValueError, 'different PSI job manifest'):
            create_folder_from_manifest(root, repaired_manifest)
        repaired = create_folder_from_manifest(root, repaired_manifest, allow_workshop_identity_repair=True)

        self.assertEqual((repaired / 'Workshop photos' / 'keep.jpg').read_bytes(), b'keep this exact file')
        self.assertEqual(repaired.parent, canonical.parent)
        self.assertFalse(folder.parent.exists())
        self.assertEqual(json.loads((repaired / 'psi-job.json').read_text()), repaired_manifest)

    def test_manifest_inbox_ignores_unrelated_json(self):
        inbox = self.folder / 'downloads'
        inbox.mkdir()
        (inbox / 'settings.json').write_text('{"theme":"dark"}')
        root = self.folder / 'inbox-uploads'
        root.mkdir()
        self.assertEqual(import_manifest_inbox(root, inbox, object()), [])


if __name__ == '__main__':
    unittest.main()
