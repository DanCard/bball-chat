"""Tests for the Python panel renderer's expiry check.

The renderer no longer parses game dates: it compares the current time with the
`expires_at` timestamp the JS poller stores in status.json (see lib/game_time.js,
whose date/time rules are tested in test/game_time.test.js).

Run with: python3 -m unittest discover -s test   (also part of `npm test`)
"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'lib'))
import render_image  # noqa: E402

# 3pm Pacific (PST) on Thu Nov 5, written the way JS toISOString() does
EXPIRES_AT = '2026-11-05T23:00:00.000Z'


def utc(hour, minute=0):
    return datetime(2026, 11, 5, hour, minute, tzinfo=timezone.utc)


class IsGameExpiredTest(unittest.TestCase):
    def test_not_expired_before_expires_at(self):
        call = {'basketball_count': 10, 'expires_at': EXPIRES_AT}
        self.assertFalse(render_image.is_game_expired(call, utc(22, 59)))

    def test_expired_after_expires_at(self):
        call = {'basketball_count': 10, 'expires_at': EXPIRES_AT}
        self.assertTrue(render_image.is_game_expired(call, utc(23, 1)))

    def test_compares_across_time_zones(self):
        from datetime import timedelta
        pacific = timezone(timedelta(hours=-8))
        call = {'expires_at': EXPIRES_AT}
        self.assertFalse(render_image.is_game_expired(call, datetime(2026, 11, 5, 14, 59, tzinfo=pacific)))
        self.assertTrue(render_image.is_game_expired(call, datetime(2026, 11, 5, 15, 1, tzinfo=pacific)))

    def test_missing_or_bad_expires_at_is_expired(self):
        self.assertTrue(render_image.is_game_expired({}))
        self.assertTrue(render_image.is_game_expired(None))
        self.assertTrue(render_image.is_game_expired({'basketball_count': 5}))
        self.assertTrue(render_image.is_game_expired({'expires_at': 'not a date'}))

    def test_renderer_no_longer_parses_dates(self):
        # Date rules live only in lib/game_time.js
        self.assertFalse(hasattr(render_image, 'GAME_EXPIRY_HOURS'))


class AuthErrorTest(unittest.TestCase):
    def test_no_error(self):
        status = {'spaces': {'mtv': {'active_call': None}, 'moffett': {}}}
        self.assertFalse(render_image.has_auth_error(status))

    def test_any_space_with_auth_error(self):
        status = {'spaces': {'mtv': {'auth_error': True}, 'moffett': {}}}
        self.assertTrue(render_image.has_auth_error(status))

    def test_non_auth_error_is_ignored(self):
        status = {'spaces': {'mtv': {'error': 'ENOTFOUND', 'auth_error': False}}}
        self.assertFalse(render_image.has_auth_error(status))

    def test_empty_status(self):
        self.assertFalse(render_image.has_auth_error({}))
        self.assertFalse(render_image.has_auth_error(None))


class StaleCacheRenderTest(unittest.TestCase):
    def test_brief_resume_blip_not_dimmed(self):
        now = datetime(2026, 12, 7, 19, 27, 1, tzinfo=timezone.utc)
        status = {'updated_at': '2026-12-07T19:05:33.000Z'}
        space = {
            'stale': True,
            'error': 'fetch failed (EAI_AGAIN)',
            'auth_error': False,
            'last_success_at': '2026-12-07T19:05:33.000Z',
        }
        # 21.5 min old (< 30 min threshold) -> stays full vibrant color
        self.assertFalse(render_image.is_space_stale_dim(space, status, now))

    def test_long_offline_cache_is_dimmed(self):
        now = datetime(2026, 12, 7, 20, 0, 0, tzinfo=timezone.utc)
        status = {'updated_at': '2026-12-07T19:05:33.000Z'}
        space = {
            'stale': True,
            'error': 'fetch failed (EAI_AGAIN)',
            'auth_error': False,
            'last_success_at': '2026-12-07T19:05:33.000Z',
        }
        # 54 min old (> 30 min threshold) -> dimmed grey
        self.assertTrue(render_image.is_space_stale_dim(space, status, now))

    def test_fresh_space_not_dimmed(self):
        now = datetime(2026, 12, 7, 20, 0, 0, tzinfo=timezone.utc)
        status = {'updated_at': '2026-12-07T19:59:00.000Z'}
        space = {'stale': False, 'last_success_at': '2026-12-07T19:59:00.000Z'}
        self.assertFalse(render_image.is_space_stale_dim(space, status, now))

    def test_corrupt_status_preserves_existing_widget_image_and_logs(self):
        tmp = tempfile.mkdtemp(prefix='bball-render-test-')
        try:
            status_path = os.path.join(tmp, 'status.json')
            config_path = os.path.join(tmp, 'config.json')
            out_main = os.path.join(tmp, 'widget.png')
            out_mtv = os.path.join(tmp, 'widget_mtv.png')
            out_mp = os.path.join(tmp, 'widget_moffett.png')
            log_path = os.path.join(tmp, 'bball.log')

            with open(out_main, 'wb') as f:
                f.write(b'EXISTING_PNG_SENTINEL')
            with open(status_path, 'w', encoding='utf-8') as f:
                f.write('{corrupt json')

            with mock.patch.multiple(
                render_image,
                CACHE_DIR=tmp,
                STATUS_FILE=status_path,
                CONFIG_FILE=config_path,
                OUTPUT_MAIN=out_main,
                OUTPUT_MTV=out_mtv,
                OUTPUT_MOFFETT=out_mp,
                LOG_FILE=log_path,
            ), mock.patch.object(sys, 'argv', ['render_image.py', '--no-refresh']):
                render_image.render()

            with open(out_main, 'rb') as f:
                self.assertEqual(f.read(), b'EXISTING_PNG_SENTINEL')
            with open(log_path, 'r', encoding='utf-8') as f:
                self.assertIn('preserving existing images', f.read())
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_cached_status_renders_counts_and_logs_summary(self):
        tmp = tempfile.mkdtemp(prefix='bball-render-test-')
        try:
            status_path = os.path.join(tmp, 'status.json')
            config_path = os.path.join(tmp, 'config.json')
            out_main = os.path.join(tmp, 'widget.png')
            out_mtv = os.path.join(tmp, 'widget_mtv.png')
            out_mp = os.path.join(tmp, 'widget_moffett.png')
            log_path = os.path.join(tmp, 'bball.log')

            future = (datetime.now(timezone.utc) + timedelta(hours=4)).isoformat().replace('+00:00', 'Z')
            recent = (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat().replace('+00:00', 'Z')
            status_obj = {
                'updated_at': recent,
                'spaces': {
                    'mtv': {
                        'stale': True,
                        'error': 'fetch failed (EAI_AGAIN)',
                        'last_success_at': recent,
                        'active_call': {'basketball_count': 11, 'expires_at': future},
                    },
                    'moffett': {
                        'stale': True,
                        'error': 'fetch failed (EAI_AGAIN)',
                        'last_success_at': recent,
                        'active_call': {'basketball_count': 4, 'expires_at': future},
                    },
                },
            }
            with open(status_path, 'w', encoding='utf-8') as f:
                json.dump(status_obj, f)
            with open(config_path, 'w', encoding='utf-8') as f:
                json.dump({'mode': 'all'}, f)

            with mock.patch.multiple(
                render_image,
                CACHE_DIR=tmp,
                STATUS_FILE=status_path,
                CONFIG_FILE=config_path,
                OUTPUT_MAIN=out_main,
                OUTPUT_MTV=out_mtv,
                OUTPUT_MOFFETT=out_mp,
                LOG_FILE=log_path,
            ), mock.patch.object(sys, 'argv', ['render_image.py', '--no-refresh']):
                render_image.render()

            self.assertTrue(os.path.exists(out_main))
            with open(log_path, 'r', encoding='utf-8') as f:
                log_text = f.read()
            self.assertIn('main=stacked(11/4)', log_text)
            self.assertIn('stale=True,dim=False', log_text)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    unittest.main()
