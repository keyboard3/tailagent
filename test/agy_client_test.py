import importlib.util
import json
import multiprocessing
import os
from pathlib import Path
import socket
import tempfile
import time
import unittest
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / 'src/agy_client.py'
spec = importlib.util.spec_from_file_location("client", path)
client = importlib.util.module_from_spec(spec)
spec.loader.exec_module(client)


class FakeHistory:
    def request(self, method, params):
        if method == 'send':
            with open('calls', 'a') as count:
                count.write('1')
            raise RuntimeError('private data')
        return {'rows': [], 'name': '桌面'}


def run(directory):
    os.umask(0o077)
    os.chdir(directory)
    client.BASE = Path(directory)
    client.serve(FakeHistory())


class TransportTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        replace = patch.object(client, 'BASE', self.directory)
        replace.start()
        self.addCleanup(replace.stop)

    def start(self):
        proc = multiprocessing.Process(target=run, args=(str(self.directory),))
        proc.start()
        self.addCleanup(proc.join, 3)
        self.addCleanup(proc.terminate)
        for _ in range(100):
            if (self.directory / 'relay.sock').is_socket():
                return
            time.sleep(.03)
        self.fail('No socket')

    def test_missing_bridge_and_public_path_fail_closed(self):
        with self.assertRaises(FileNotFoundError):
            client.relay({'method': 'catalog'})
        self.directory.chmod(0o755)
        with self.assertRaises(PermissionError):
            client.endpoint()

    def test_single_dispatch_and_recovery(self):
        self.start()
        self.assertEqual(client.relay({'method': 'initialize'}), {'protocolVersion': 1})
        for method in ('cancel', 'send'):
            with self.assertRaises(ValueError) as error:
                client.relay({'method': method})
            self.assertNotIn('private data', str(error.exception))
        self.assertEqual((self.directory / 'calls').read_text(), '1')
        self.assertEqual(client.relay({'method': 'catalog'})['name'], '桌面')

    def test_expired_admission_is_not_processed(self):
        self.start()
        with socket.socket(socket.AF_UNIX) as conn:
            conn.connect(client.endpoint())
            conn.sendall(client.encode(dict(started=time.time()-6, method='send', params={})))
            self.assertEqual(conn.recv(1), b'')
        self.assertFalse((self.directory / 'calls').exists())


if __name__ == '__main__':
    unittest.main()
