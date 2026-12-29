import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import psi_uploads as u


class SchedulerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.folder = self.root / 'fictional-vehicle'
        self.folder.mkdir()
        self.photo_dir = self.folder / 'Workshop photos'
        self.photo_dir.mkdir()
        self.now = time.time()
        self.source = self.photo_dir / 'fictional.jpg'
        self.source.write_bytes(b'fictional photo data')
        os.utime(self.source, (self.now - 10, self.now - 10))
        self.account = SimpleNamespace(pause_file=None)
        self.args = SimpleNamespace(sync_days_back=30, manifest_inbox=None)
        self.state = {'schema': 1, 'folders': {}, 'last_full': self.now}
        self.remote = 'fingerprint-a'
        self.remote_calls = 0
        self.upload_calls = 0
        self.download_calls = 0
        self.fail = False
        self.patchers = [
            patch.object(u, 'local_folder_scan', return_value=([self.folder], [])),
            patch.object(u, 'sync_job_folders', side_effect=self.remote_jobs),
            patch.object(u, 'configure_report_scan', side_effect=self.remote_scope),
            patch.object(u, 'remote_work_fingerprint', side_effect=self.remote_fingerprint),
            patch.object(u, 'sync_portal_records', side_effect=self.download),
            patch.object(u, 'process_job', side_effect=self.upload),
        ]
        for p in self.patchers:
            p.start()

    def tearDown(self):
        for p in reversed(self.patchers):
            p.stop()
        self.temp.cleanup()

    def remote_jobs(self, *_):
        self.remote_calls += 1
        return [], []

    def remote_scope(self, *_):
        self.remote_calls += 1
        self.account.verified_jobs['fictional'] = {'old': True}

    def remote_fingerprint(self, *_):
        self.remote_calls += 1
        return self.remote

    def download(self, *_):
        self.download_calls += 1

    def upload(self, *_):
        # No previous batch may authorize writes.
        self.assertEqual(self.account.verified_jobs, {})
        self.assertEqual(self.account.profile_scope_rows, {})
        self.assertEqual(self.account.report_rows, {})
        self.upload_calls += 1
        if self.fail:
            raise OSError('synthetic failure')
        status = self.folder / '.psi-upload-status.json'
        if status.exists():
            status.write_text('{}')

    def cycle(self, seconds, *, remote=False, full=False):
        return u.watch_cycle(self.root, self.account, self.args, self.state,
                             self.now + seconds, remote_due=remote, force_full=full)

    def test_idle_polls_zero_supabase_calls_then_local_change_immediate(self):
        self.assertEqual(self.cycle(0)['processed'], 1)
        for second in range(10, 290, 10):
            self.assertEqual(self.cycle(second)['processed'], 0)
        self.assertEqual((self.remote_calls, self.upload_calls, self.download_calls), (0, 1, 0))
        self.source.write_bytes(b'changed photo')
        os.utime(self.source, (self.now + 291, self.now + 291))
        self.assertEqual(self.cycle(300)['processed'], 1)
        self.assertEqual(self.upload_calls, 2)

    def test_remote_incremental_metadata_then_daily_full(self):
        self.cycle(0, remote=True)
        self.cycle(10)
        self.assertEqual(self.download_calls, 1)
        self.cycle(300, remote=True)
        self.assertEqual((self.upload_calls, self.download_calls), (1, 1))
        self.remote = 'fingerprint-b'
        self.cycle(600, remote=True)
        self.assertEqual((self.upload_calls, self.download_calls), (1, 2))
        out = self.cycle(86401, remote=True)
        self.assertTrue(out['full'])
        self.assertEqual((self.upload_calls, self.download_calls), (2, 3))
        self.assertEqual(self.state['last_full'], self.now + 86401)

    def test_retry_backoff_persistent_across_restart(self):
        self.fail = True
        self.cycle(0)
        self.assertEqual(self.upload_calls, 1)
        self.state = u.read_watch_state(self.root)
        self.cycle(10)
        self.assertEqual(self.upload_calls, 1)
        self.fail = False
        self.cycle(30)
        self.assertEqual(self.upload_calls, 2)
        self.cycle(50)
        self.assertEqual(self.upload_calls, 2)

    def test_partial_file_age_reconsidered_after_settle(self):
        os.utime(self.source, (self.now, self.now))
        first = u.local_work_fingerprint(self.folder, self.now)
        later = u.local_work_fingerprint(self.folder, self.now + 10)
        self.assertNotEqual(first, later)

    def test_file_added_during_processing_not_skipped(self):
        old = self.upload
        def racing_upload(*args):
            old(*args)
            new = self.photo_dir / 'arrives-during-scan.jpg'
            if not new.exists():
                new.write_bytes(b'another source')
                os.utime(new, (self.now - 5, self.now - 5))
        with patch.object(u, 'process_job', side_effect=racing_upload):
            self.cycle(0)
            self.cycle(10)
        self.assertEqual(self.upload_calls, 2)

    def test_scheduler_bad_state_is_never_trusted(self):
        p = self.root / '.psi-watch-state.json'
        p.write_text('not valid JSON')
        self.assertEqual(u.read_watch_state(self.root)['folders'], {})
        p.write_text(json.dumps({'schema': 1, 'folders': ['invalid']}))
        self.assertEqual(u.read_watch_state(self.root)['folders'], {})


if __name__ == '__main__':
    unittest.main()
