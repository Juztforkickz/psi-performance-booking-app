import hashlib,json,os,tempfile,time,unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image
import psi_uploads as app

class InvoiceHistoryTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.folder=Path(self.temp.name)
        (self.folder/'Invoice archive').mkdir()
        self.root={'id':'root','kind':'invoice','title':'Xero invoice INV-1234','invoice_canonical_id':None}
        self.old={'id':'old','kind':'invoice','title':'Invoice INV-1234','invoice_canonical_id':'root'}
        self.records={'root':self.root,'old':self.old}
        self.current=b'%PDF-1.7 current';self.previous=b'%PDF-1.7 original history'
        self.asset={'record_id':'root','ready':True,'mime_type':'application/pdf','sha256':hashlib.sha256(self.current).hexdigest()}
        self.path=self.folder/'Invoice archive'/'Invoice INV-1234.pdf';self.path.write_bytes(self.previous)
        os.utime(self.path,(time.time()-10,time.time()-10))
        self.state={str(self.path.relative_to(self.folder)):{'status':'uploaded','record_id':'old','job_id':'original-visit','key':'original-source'}}
    def tearDown(self):self.temp.cleanup()
    def test_numbered_copy_suffix_is_not_a_different_invoice_number(self):
        self.assertEqual(app.invoice_identity('Invoice INV-1234 (2).pdf'),'INV1234')
    def test_revision_retirement_is_reversible_preserves_visit_and_repeats_once(self):
        (self.folder/'Invoice archive'/'INV-1234.pdf').write_bytes(self.current)
        moved=app.archive_invoice_revisions(self.folder,self.state,self.records,[self.asset])
        self.assertEqual(len(moved),1);self.assertFalse(self.path.exists())
        item=moved[0]
        self.assertEqual((self.folder/item['history_path']).read_bytes(),self.previous)
        self.assertEqual((self.folder/item['backup_path']).read_bytes(),self.previous)
        self.assertEqual(self.state[item['history_path']]['job_id'],'original-visit')
        self.assertEqual(self.state[item['history_path']]['key'],'original-source')
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,[self.asset]),[])
    def test_missing_current_or_unfinished_receipt_does_not_retire_anything(self):
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,[self.asset]),[])
        (self.folder/'Invoice archive'/'INV-1234.pdf').write_bytes(self.current)
        self.state[str(self.path.relative_to(self.folder))]['status']='prepared'
        self.assertEqual(app.archive_invoice_revisions(self.folder,self.state,self.records,[self.asset]),[])
        self.assertTrue(self.path.exists())
    def test_invoice_revisions_download_to_history_and_are_not_downloaded_again(self):
        manifest={'customer_id':'owner','vehicle_id':'vehicle','job_id':'original-visit'}
        reader=lambda:(self.previous,'application/pdf')
        n=app._save_report_download(self.folder,'Invoice archive','asset:old','revision','INV-1234',reader,self.state,manifest,'old',None,invoice_history='INV1234')
        self.assertEqual(n,1)
        self.assertTrue(self.state['_cloud_downloads']['asset:old']['path'].startswith('.psi-invoice-history'))
        def forbidden():self.fail('Completed history receipt must skip downloading')
        self.assertEqual(app._save_report_download(self.folder,'Invoice archive','asset:old','revision','INV-1234',forbidden,self.state,manifest,'old',None,invoice_history='INV1234'),0)
    def test_source_vehicle_attribution_survives_a_later_workshop_visit(self):
        default={'job_id':'new-visit','job_date':'2026-12-08','vehicle_id':'vehicle'}
        prior={'vehicle_level':True,'key':'pc:vehicle-vehicle:photos:digest','occurred_on':'2026-12-07'}
        result=app._flat_job_for_source(prior,{'new-visit':default},default)
        self.assertIsNone(result['job_id']);self.assertEqual(result['job_date'],'2026-12-07')
        with self.assertRaisesRegex(ValueError,'different vehicle'):
            app._flat_job_for_source(prior,{},dict(default,vehicle_id='different'))
    def test_photo_upload_needs_no_visit_and_keeps_completed_receipt(self):
        manifest={'schema':1,'project_ref':'test','customer_id':'owner','vehicle_id':'vehicle','job_id':None,'job_date':'2026-12-08','profile_only':True}
        folder=self.folder/'Workshop photos';folder.mkdir();photo=folder/'car.jpg'
        Image.new('RGB',(64,48),'blue').save(photo);os.utime(photo,(time.time()-10,time.time()-10));original=photo.read_bytes()
        writes=[];record={'id':'record','published_at':None,'customer_id':'owner','vehicle_id':'vehicle'}
        class Connection:
            user_id='staff'
            def call(_,path,method='GET',payload=None,**kwargs):
                if method=='GET':return []
                writes.append((path,method,payload))
                return [record] if path=='/rest/v1/vault_records' else None
        with patch.object(app,'sync_manifest_for',return_value=manifest),patch.object(app,'published_photos',return_value=[]),patch.object(app,'ensure_object'):
            state=app.process_job(self.folder,Connection())
            receipt=state[str(photo.relative_to(self.folder))]
            self.assertEqual(receipt['status'],'uploaded',receipt)
            self.assertEqual(receipt['record_id'],'record')
            self.assertIsNone(receipt['job_id'])
            self.assertTrue(receipt['vehicle_level'])
            self.assertEqual(photo.read_bytes(),original)
            n=len(writes);app.process_job(self.folder,Connection());self.assertEqual(len(writes),n)
        self.assertFalse((self.folder/'psi-job.json').exists())
        self.assertIsNone(next(x[2] for x in writes if x[0]=='/rest/v1/vault_records')['job_id'])
    def test_unbooked_photo_scope_uses_exact_live_ids_and_rejects_owner_changes(self):
        customer='a4100000-0000-4000-8000-000000000001';vehicle='a4200000-0000-4000-8000-000000000001'
        marker={'awaiting_job':True,'identity':['test','customer_id',customer,vehicle],'description':['TEST42']}
        owner={'project_ref':'test','owner_type':'app','customer_id':customer}
        class Connection:
            url='https://test.supabase.co'
            wrong=False
            def call(_,path):
                if 'customer_profiles' in path:return [{'user_id':customer,'account_state':'active'}]
                return [{'id':vehicle,'customer_id':'different' if _.wrong else customer,'registration':'TEST42','archived_at':None}]
        connection=Connection()
        with patch.object(app,'_read_vehicle_workspace',return_value=marker),patch.object(app,'_read_customer_marker',return_value=owner):
            manifest=app.sync_manifest_for(self.folder,connection)
            self.assertTrue(manifest['profile_only']);self.assertIsNone(manifest['job_id'])
            connection.wrong=True
            with self.assertRaisesRegex(ValueError,'verified active owner'):app.sync_manifest_for(self.folder,connection)

if __name__=='__main__':unittest.main()
