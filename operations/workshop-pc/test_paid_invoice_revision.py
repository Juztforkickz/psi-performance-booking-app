import hashlib
import os
import tempfile
import time
import unittest
from pathlib import Path

import psi_uploads as app


def invoice_pdf(path, number='INV-9999', total='100.00', due='0.00', paid='100.00', extra=''):
    lines = ['Tax Invoice', 'Invoice number', number, 'Total ' + total,
             'Amount due $' + due]
    if paid is not None:
        lines.append('Less amount paid ' + paid)
    if extra:
        lines.append(extra)
    text = ('BT /F1 12 Tf 16 TL 40 700 Td ' +
            ' T* '.join('(' + line + ') Tj' for line in lines) + ' ET').encode('ascii')
    objs = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        b'<< /Length ' + str(len(text)).encode() + b' >>\nstream\n' + text + b'\nendstream',
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]
    data = b'%PDF-1.4\n'
    offsets = [0]
    for i, obj in enumerate(objs, 1):
        offsets.append(len(data))
        data += str(i).encode() + b' 0 obj\n' + obj + b'\nendobj\n'
    xref = len(data)
    data += b'xref\n0 6\n0000000000 65535 f \n'
    for offset in offsets[1:]:
        data += f'{offset:010d} 00000 n \n'.encode()
    data += f'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()
    path.write_bytes(data)
    os.utime(path, (time.time()-10, time.time()-10))
    return hashlib.sha256(data).hexdigest()


class PaidInvoiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self.tmp.name)
        self.archive = self.folder / 'Invoice archive'
        self.archive.mkdir()
        self.history = self.folder / '.psi-invoice-history' / 'INV9999'
        self.history.mkdir(parents=True)
        self.stale = self.archive / 'INV-9999.pdf'
        self.paid = self.history / 'Invoice INV-9999.pdf'
        self.old_hash = invoice_pdf(self.stale, due='100.00', paid=None)
        self.new_hash = invoice_pdf(self.paid)
        self.ref = '00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002'
        self.owner = {'customer_id':'fictional-owner', 'vehicle_id':'fictional-vehicle'}
        self.records = {
            'root': {'id':'root', 'kind':'invoice', 'title':'Xero invoice INV-9999',
                     'invoice_canonical_id':None, 'source':'xero','source_reference':self.ref,
                     'invoice_current_record_id':'paid','invoice_current_asset_sha256':self.new_hash, **self.owner},
            'paid': {'id':'paid','kind':'invoice','title':'Invoice INV-9999',
                     'invoice_canonical_id':'root','source':'xero', 'source_reference':self.ref+':'+self.new_hash, **self.owner},
        }
        self.assets = [
            {'record_id':'root','ready':True,'mime_type':'application/pdf','sha256':self.old_hash, **self.owner},
            {'record_id':'paid','ready':True,'mime_type':'application/pdf','sha256':self.new_hash, **self.owner},
        ]
        self.state = {
            str(self.stale.relative_to(self.folder)):{'status':'uploaded','record_id':'root','job_id':'fictional-visit'},
            str(self.paid.relative_to(self.folder)):{'status':'uploaded','record_id':'paid','job_id':'fictional-visit'},
        }

    def tearDown(self):
        self.tmp.cleanup()

    def test_explicit_pdf_evidence(self):
        self.assertEqual(app.invoice_pdf_evidence(self.stale, 'INV9999'), (10000,10000))
        self.assertEqual(app.invoice_pdf_evidence(self.paid, 'INV9999'), (10000,0))
        self.assertIsNone(app.invoice_pdf_evidence(self.paid, 'INV9998'))
        invoice_pdf(self.paid, paid=None)
        self.assertIsNone(app.invoice_pdf_evidence(self.paid, 'INV9999'))

    def test_verified_provider_paid_revision_is_current_not_stale_root(self):
        moves = app.archive_invoice_revisions(self.folder,self.state,self.records,self.assets)
        self.assertEqual(len(moves),1)
        self.assertFalse(self.stale.exists())
        self.assertTrue(self.paid.exists())
        active = list(self.archive.glob('*.pdf'))
        self.assertEqual(len(active),1)
        self.assertEqual(hashlib.sha256(active[0].read_bytes()).hexdigest(),self.new_hash)
        backup = self.folder / moves[0]['backup_path']
        self.assertEqual(hashlib.sha256(backup.read_bytes()).hexdigest(),self.old_hash)
        self.assertEqual(self.state['_current_invoice_pdf']['INV9999']['sha256'],self.new_hash)
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,self.assets),[])
        self.assertEqual(len(list(self.archive.glob('*.pdf'))),1)

    def test_unverified_staff_paid_is_preserved_for_xero_review(self):
        self.records['paid']['source']='staff'
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,self.assets),[])
        self.assertTrue(self.stale.exists() and self.paid.exists())
        self.assertIn('INV9999',self.state['_invoice_pdf_review'])
        self.assertNotIn('INV9999',self.state['_current_invoice_pdf'])

    def test_provider_pointer_missing_never_promotes_even_valid_paid_pdf(self):
        self.records['root'].pop('invoice_current_record_id')
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,self.assets),[])
        self.assertTrue(self.stale.exists() and self.paid.exists())
        self.assertIn('INV9999', self.state['_invoice_pdf_review'])

    def test_conflicting_provider_id_or_vehicle_never_promotes(self):
        self.records['paid']['source_reference'] = self.ref.replace('000000000002','000000000009')
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,self.assets),[])
        self.assertTrue(self.stale.exists())
        self.records['paid']['source_reference'] = self.ref+':'+self.new_hash
        self.records['paid']['vehicle_id'] = 'another-vehicle'
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,self.assets),[])
        self.assertTrue(self.stale.exists())

    def test_conflicting_total_never_promotes(self):
        digest = invoice_pdf(self.paid,total='150.00',paid='150.00')
        self.assets[1]['sha256'] = digest
        self.records['paid']['source_reference'] = self.ref+':'+digest
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,self.assets),[])
        self.assertTrue(self.stale.exists() and self.paid.exists())

    def test_two_distinct_paid_revisions_require_review(self):
        another=self.history/'Xero invoice INV-9999.pdf'
        digest = invoice_pdf(another,extra='different paid rendering')
        self.records['second']={**self.records['paid'],'id':'second','source_reference':self.ref+':'+digest}
        self.assets.append({**self.assets[1],'record_id':'second','sha256':digest})
        self.state[str(another.relative_to(self.folder))]={'status':'uploaded','record_id':'second'}
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,self.assets),[])
        self.assertTrue(self.stale.exists() and another.exists())
        self.assertIn('INV9999',self.state['_invoice_pdf_review'])

    def test_distinct_unknown_active_staff_copy_not_hidden(self):
        self.assets=self.assets[:1]
        separate=self.archive/'Staff INV-9999.pdf'
        # Valid identity label with existing invoice number, no verified record/sha.
        separate=self.archive/'Invoice INV-9999 (2).pdf'
        invoice_pdf(separate)
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,self.assets),[])
        self.assertTrue(self.stale.exists() and separate.exists())
        self.assertIn('INV9999', self.state['_invoice_pdf_review'])


if __name__ == '__main__':
    unittest.main()
