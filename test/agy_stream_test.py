import io
import json
import os
from pathlib import Path
from queue import Queue
import sys
import threading
import unittest
from unittest.mock import patch

with patch.object(sys, "path", [str(Path(__file__).resolve().parents[1] / "src")] + sys.path):
    import agy_stream as stream


def frame(update):
    data = json.dumps({"update": update}).encode()
    return stream.HEADER.pack(0, len(data)) + data


def initial(sid):
    return frame({"conversationId": sid, "trajectoryId": "t", "fullyIdle": True,
                  "mainTrajectoryUpdate": {"stepsUpdate": {"totalLength": 0}}})


class FakeConnection:
    status = 200

    def __init__(self):
        self.sock = self
        self.chunks = Queue()
        self.buffer = io.BytesIO()
        self.stopped = threading.Event()

    def connect(self):
        pass

    def settimeout(self, timeout):
        pass

    def request(self, method, path, body, headers):
        self.request_args = method, path, body, headers

    def getresponse(self):
        return self

    def getheader(self, name, default):
        return stream.CONTENT

    def read(self, size):
        if self.buffer.tell() == len(self.buffer.getvalue()):
            self.buffer = io.BytesIO(self.chunks.get(timeout=2))
        return self.buffer.read(size)

    def shutdown(self, how):
        self.stopped.set()
        self.chunks.put(b"")

    def close(self):
        pass


class StreamTest(unittest.TestCase):
    def setUp(self):
        self.connections = Queue()

        def connect(host, port, timeout):
            conn = FakeConnection()
            self.connections.put(conn)
            return conn

        for mock in (patch.dict(os.environ, {"ANTIGRAVITY_LS_ADDRESS": "localhost:1234",
                                            "ANTIGRAVITY_CSRF_TOKEN": "synthetic"}, clear=True),
                     patch.object(stream.http.client, "HTTPConnection", side_effect=connect),
                     patch.object(stream, "RETRY", .03)):
            mock.start()
            self.addCleanup(mock.stop)
        self.pool = stream.Streams()
        self.addCleanup(self.stop)

    def stop(self):
        self.pool.close()
        with self.pool._changed:
            self.assertTrue(self.pool._changed.wait_for(lambda: not self.pool._workers, 1))

    def open(self, sid="a"):
        self.assertIsNone(self.pool.get(sid))
        conn = self.connections.get(timeout=1)
        conn.chunks.put(initial(sid))
        self.assertIsNotNone(self.pool.get(sid, 1))
        return conn

    def test_exact_loopback_and_required_identity(self):
        self.assertEqual(stream.endpoint(), ("127.0.0.1", 1234, "synthetic"))
        for addr in ("example.org:80", "localhost:0", "127.0.0.1:65536", "localhost:80/x",
                     "localhost:1@elsewhere:2", "http://localhost:1234", "[::2]:1234"):
            os.environ["ANTIGRAVITY_LS_ADDRESS"] = addr
            with self.assertRaises(ValueError):
                stream.endpoint()
        os.environ["ANTIGRAVITY_LS_ADDRESS"] = "[::1]:80"
        self.assertEqual(stream.endpoint()[0], "::1")
        del os.environ["ANTIGRAVITY_CSRF_TOKEN"]
        with self.assertRaises(ValueError):
            stream.endpoint()

    def test_single_read_only_subscription_and_independent_snapshots(self):
        self.assertIsNone(self.pool.wait_change("unknown", None, .1))
        self.assertTrue(self.connections.empty())
        conn = self.open()
        method, path, body, headers = conn.request_args
        self.assertEqual((method, path), ("POST", "/exa.language_server_pb.LanguageServerService/StreamAgentStateUpdates"))
        self.assertEqual(headers["X-Codeium-Csrf-Token"], "synthetic")
        self.assertEqual(stream.HEADER.unpack(body[:5]), (0, len(body) - 5))
        self.assertEqual(json.loads(body[5:]), {"conversationId": "a"})
        before = self.pool.get("a")
        self.assertEqual(self.pool.wait_change("a", before, .01), before)
        conn.chunks.put(frame({"fullyIdle": False}))
        after = self.pool.wait_change("a", before, 1)
        self.assertTrue(after["running"])
        after["info"]["secret"] = 1
        self.assertEqual(self.pool.get("a")["info"], {})
        self.assertTrue(self.connections.empty())
        self.pool.drop("a")
        self.assertTrue(conn.stopped.wait(1))
        self.assertIsNone(self.pool.wait_change("a", before, 1))
        self.pool.close()
        self.assertIsNone(self.pool.get("a"))

    def test_directory_ignores_ambiguous_ids_and_non_labels(self):
        result = {}
        for i, name in enumerate(["Gemini Hydrogen (Low)", "First", "Second", "MODEL_PLACEHOLDER_M527", "bad\nlabel"]):
            result[str(i)] = dict(model="MODEL_PLACEHOLDER_M" + str([527, 1, 1, 2, 3][i]), displayName=name)
        result["gemini-4-hydrogen-low"] = result.pop("0")
        for suffix, number in (("high", 525), ("tiered-high", 530), ("other", 530)):
            result["gemini-4-hydrogen-" + suffix] = dict(
                model="MODEL_PLACEHOLDER_M" + str(number), displayName="Gemini Hydrogen (High)")
        with patch.object(stream.http.client, "HTTPConnection", return_value=FakeConnection()) as new:
            conn = new.return_value
            conn.chunks.put(json.dumps({"response": {"models": result}}).encode())
            self.assertEqual(stream.model_labels(), {
                "MODEL_PLACEHOLDER_M527": dict(model="Gemini Hydrogen (Low)", modelId="gemini-4-hydrogen-low"),
                "MODEL_PLACEHOLDER_M525": dict(model="Gemini Hydrogen (High)", modelId="gemini-4-hydrogen-high"),
                "MODEL_PLACEHOLDER_M530": dict(model="Gemini Hydrogen (High)")})
            self.assertEqual(conn.request_args[:3], ("POST", "/exa.language_server_pb.LanguageServerService/GetAvailableModels", b"{}"))

    def test_directory_is_optional_async_and_shared(self):
        conn = self.open()
        code = "MODEL_PLACEHOLDER_M527"
        row = dict(type="CORTEX_STEP_TYPE_PLANNER_RESPONSE", metadata=dict(generatorModel=code),
                   plannerResponse=dict(response="测试"))
        def push():
            conn.chunks.put(frame(dict(mainTrajectoryUpdate=dict(stepsUpdate=dict(
                totalLength=1, indices=[0], steps=[row])))))
        before = self.pool.get("a")
        release = threading.Event()
        actual = dict(model="Actual", modelId="actual-low")
        with patch.object(stream, "model_labels", side_effect=lambda: release.wait(2) and {code: actual}) as lookup:
            push()
            partial = self.pool.wait_change("a", before, 1)
            self.assertEqual(partial["steps"][0]["text"], "测试")
            self.assertEqual(partial["info"], {"modelPending": True})
            release.set()
            resolved = self.pool.wait_change("a", partial, 1)
            self.assertEqual(resolved["info"], actual)
            self.assertNotIn(code, repr(resolved))
            self.assertEqual(self.pool.get("a"), resolved)
            lookup.assert_called_once()
        with patch.object(stream, "model_labels", side_effect=OSError()):
            self.pool._refresh_at = 0
            partial["info"] = {}
            self.assertEqual(self.pool.wait_change("a", resolved, 1), partial)
            self.assertEqual(self.pool.get("a"), partial)

    def test_disconnect_and_delta_or_wrong_session_cannot_revive_old_snapshot(self):
        conn = self.open()
        before = self.pool.get("a")
        conn.chunks.put(b"")
        self.assertIsNone(self.pool.wait_change("a", before, 1))
        for bad in (frame({"fullyIdle": False}), initial("b"), stream.HEADER.pack(0, 8_000_000),
                    stream.HEADER.pack(1, 1), stream.HEADER.pack(2, 1)):
            self.connections.get(timeout=1).chunks.put(bad)
        fresh = self.connections.get(timeout=1)
        self.assertIsNone(self.pool.get("a"))
        fresh.chunks.put(initial("a"))
        self.assertEqual(self.pool.get("a", 1), before)

    def test_frame_timeout(self):
        with patch.object(stream, "TIMEOUT", .1):
            conn = self.open()
            self.assertIsNone(self.pool.wait_change("a", self.pool.get("a"), 1))
            self.assertTrue(conn.stopped.wait(1))
            self.pool.drop("a")

    def test_idle_lease(self):
        with patch.object(stream, "LEASE", .1):
            conn = self.open("b")
            self.assertTrue(conn.stopped.wait(1))
            self.assertIsNone(self.pool.wait_change("b", None, .1))

    def test_capacity_protects_recent_reads_and_evicts_inactive(self):
        with patch.object(stream, "MAX_STREAMS", 1):
            conn = self.open()
            self.assertIsNone(self.pool.get("b"))
            self.assertFalse(conn.stopped.is_set())
            with patch.object(stream, "EVICT_AFTER", 0):
                self.assertIsNone(self.pool.get("b", .1))
            self.assertTrue(conn.stopped.is_set())
            self.connections.get(timeout=1).chunks.put(initial("b"))
            self.assertIsNotNone(self.pool.get("b", 1))


if __name__ == "__main__":
    unittest.main()
