"""The RFC 9309 mode of tools/robots_check.py (`gate(url, rfc=True)`, `--rfc9309`).

The Job Search app asks for this mode. A robots.txt that is missing (4xx) or that
answers with something that is not a robots file (an HTML page, a redirect that
ends on a page) publishes no restrictions, so the page may be read. A server
error, a timeout or a network failure is tried once more, and if it fails again
the verdict is "unconfirmed" (exit 3): the caller does not open the site this
time and remembers nothing, so the next look asks again. A real robots.txt keeps
being obeyed exactly as in the default mode, which these tests also pin: the
default mode is what the CLI skills (/apply, /scrape, tools/fetch_page.py) keep.

Real curl against a local HTTP server; the server only listens on loopback, so
its name is made to look public for the address check.
"""

import http.server
import os
import shutil
import subprocess
import sys
import threading
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "tools"))

import robots_check  # noqa: E402

DISALLOW_SECRET = "User-agent: *\nDisallow: /secret\n"
ALLOW_ALL = "User-agent: *\nAllow: /\n"
HTML = "<html><head><title>Not found</title></head><body><h1>Sorry</h1></body></html>"
LOOPBACK_AS_PUBLIC = (
    "import ipaddress, runpy, sys; ipaddress.IPv4Address.is_global = True; "
    "sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')"
)


def setUpModule():
    if not shutil.which("curl"):
        raise unittest.SkipTest("curl is not installed")
    env = {k: v for k, v in os.environ.items() if not k.lower().endswith("_proxy")}
    env["NO_PROXY"] = env["no_proxy"] = "*"
    patcher = mock.patch.dict(os.environ, env, clear=True)
    patcher.start()
    unittest.addModuleCleanup(patcher.stop)


class Site:
    """A local site. `answer(path, agent)` returns (status, headers, body) with a
    bytes body, or (status, headers, [chunks]) to send it chunked with no length."""

    def __init__(self, answer):
        self.seen = []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):  # noqa: N802
                agent = self.headers.get("User-Agent", "")
                outer.seen.append((self.path, agent))
                status, headers, body = answer(self.path, agent)
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                if isinstance(body, list):
                    self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()
                    try:
                        for chunk in body:
                            self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                        self.wfile.write(b"0\r\n\r\n")
                    except OSError:
                        pass
                else:
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    try:
                        self.wfile.write(body)
                    except OSError:
                        pass

            def log_message(self, *args):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def url(self, path="/jobs"):
        return f"http://public.test:{self.port}{path}"

    @property
    def robots_requests(self):
        return [s for s in self.seen if s[0] == "/robots.txt"]


class RfcCase(unittest.TestCase):
    def setUp(self):
        real = robots_check._public_addresses
        patcher = mock.patch.object(
            robots_check, "_public_addresses",
            lambda host, port: ["127.0.0.1"] if host == "public.test" else real(host, port))
        patcher.start()
        self.addCleanup(patcher.stop)
        pause = mock.patch.object(robots_check, "RETRY_PAUSE_SECONDS", 0)
        pause.start()
        self.addCleanup(pause.stop)

    def site(self, answer):
        site = Site(answer)
        self.addCleanup(site.close)
        return site

    def text(self, body, status=200, headers=None):
        return lambda path, agent: (status, headers or {"Content-Type": "text/plain"}, body.encode()) \
            if path == "/robots.txt" else (200, {}, b"page")

    def rfc(self, url):
        return robots_check.gate(url, rfc=True)


class TestNothingPublished(RfcCase):
    """4xx and not-a-robots-file answers mean no restrictions."""

    def test_missing_robots_txt_allows(self):
        site = self.site(self.text("not here", status=404))
        rc, msg = self.rfc(site.url())
        self.assertEqual(rc, 0, msg)

    def test_other_4xx_allows(self):
        for status in (401, 403, 410):
            with self.subTest(status=status):
                site = self.site(self.text("no", status=status))
                rc, msg = self.rfc(site.url())
                self.assertEqual(rc, 0, msg)

    def test_html_page_at_robots_txt_allows(self):
        site = self.site(self.text(HTML, headers={"Content-Type": "text/html"}))
        rc, msg = self.rfc(site.url())
        self.assertEqual(rc, 0, msg)
        self.assertIn("ALLOWED", msg)

    def test_redirect_that_ends_on_a_page_allows(self):
        def answer(path, agent):
            if path == "/robots.txt":
                return 302, {"Location": f"http://public.test:{site.port}/home"}, b""
            return 200, {"Content-Type": "text/html"}, HTML.encode()

        site = self.site(answer)
        rc, msg = self.rfc(site.url())
        self.assertEqual(rc, 0, msg)
        self.assertIn("/home", [p for p, _ in site.seen])

    def test_redirect_that_ends_on_a_real_file_obeys_it(self):
        def answer(path, agent):
            if path == "/robots.txt":
                return 301, {"Location": f"http://public.test:{site.port}/policy.txt"}, b""
            return 200, {"Content-Type": "text/plain"}, DISALLOW_SECRET.encode()

        site = self.site(answer)
        self.assertEqual(self.rfc(site.url("/secret/x"))[0], 1)
        self.assertEqual(self.rfc(site.url("/jobs"))[0], 0)

    def test_the_default_mode_still_refuses_an_html_page(self):
        site = self.site(self.text(HTML, headers={"Content-Type": "text/html"}))
        rc, msg = robots_check.gate(site.url())
        self.assertEqual(rc, 1, msg)
        self.assertTrue(msg.startswith("UNCONFIRMED"), msg)

    def test_a_refused_honest_agent_is_read_as_a_browser_and_the_file_obeyed(self):
        def answer(path, agent):
            if path == "/robots.txt" and agent == "Claude-User":
                return 403, {}, b"denied"
            return 200, {"Content-Type": "text/plain"}, DISALLOW_SECRET.encode()

        site = self.site(answer)
        self.assertEqual(self.rfc(site.url("/secret"))[0], 1)

    def test_an_html_challenge_for_the_honest_agent_does_not_hide_the_browser_file(self):
        def answer(path, agent):
            if path == "/robots.txt" and agent == "Claude-User":
                return 200, {"Content-Type": "text/html"}, HTML.encode()
            return 200, {"Content-Type": "text/plain"}, DISALLOW_SECRET.encode()

        site = self.site(answer)
        self.assertEqual(self.rfc(site.url("/secret"))[0], 1)
        self.assertEqual(self.rfc(site.url("/jobs"))[0], 0)


class TestARealFile(RfcCase):
    def test_a_file_that_disallows_the_path_refuses(self):
        site = self.site(self.text(DISALLOW_SECRET))
        rc, msg = self.rfc(site.url("/secret/page"))
        self.assertEqual(rc, 1, msg)
        self.assertTrue(msg.startswith("DISALLOWED"), msg)

    def test_a_file_that_allows_the_path_allows(self):
        site = self.site(self.text(DISALLOW_SECRET))
        rc, msg = self.rfc(site.url("/jobs"))
        self.assertEqual(rc, 0, msg)

    def test_an_empty_file_allows(self):
        site = self.site(self.text(""))
        self.assertEqual(self.rfc(site.url())[0], 0)


class TestOversizedFile(RfcCase):
    """RFC 9309: parse the first 500 KiB, ignore the rest. Not unconfirmed."""

    PAD = "#" + "x" * 1000 + "\n"

    def big(self, head="", tail=""):
        filler = self.PAD * (520 * 1024 // len(self.PAD))
        return (head + filler + tail).encode()

    def test_a_rule_inside_the_first_500_kib_is_obeyed(self):
        body = self.big(head=DISALLOW_SECRET)
        self.assertGreater(len(body), 500 * 1024)
        site = self.site(lambda p, a: (200, {"Content-Type": "text/plain"}, body))
        rc, msg = self.rfc(site.url("/secret"))
        self.assertEqual(rc, 1, msg)
        self.assertEqual(self.rfc(site.url("/jobs"))[0], 0)

    def test_a_rule_after_the_first_500_kib_is_not_read(self):
        body = self.big(head="User-agent: *\nAllow: /\n", tail="Disallow: /jobs\n")
        site = self.site(lambda p, a: (200, {"Content-Type": "text/plain"}, body))
        rc, msg = self.rfc(site.url("/jobs"))
        self.assertEqual(rc, 0, msg)

    def test_a_chunked_oversized_file_is_read_the_same_way(self):
        body = self.big(head=DISALLOW_SECRET)
        chunks = [body[i:i + 65536] for i in range(0, len(body), 65536)]
        site = self.site(lambda p, a: (200, {"Content-Type": "text/plain"}, chunks))
        self.assertEqual(self.rfc(site.url("/secret"))[0], 1)
        self.assertEqual(self.rfc(site.url("/jobs"))[0], 0)

    def test_the_default_mode_still_refuses_it(self):
        body = self.big(head=DISALLOW_SECRET)
        site = self.site(lambda p, a: (200, {"Content-Type": "text/plain"}, body))
        rc, msg = robots_check.gate(site.url("/jobs"))
        self.assertEqual(rc, 1, msg)
        self.assertTrue(msg.startswith("UNCONFIRMED"), msg)


class TestCouldNotBeLoaded(RfcCase):
    """5xx, a timeout and a network failure are asked again once; then unconfirmed."""

    def test_a_server_error_twice_is_unconfirmed_after_exactly_two_asks(self):
        site = self.site(self.text("oops", status=500))
        rc, msg = self.rfc(site.url())
        self.assertEqual(rc, 3, msg)
        self.assertTrue(msg.startswith("UNCONFIRMED"), msg)
        self.assertEqual(len(site.robots_requests), 2)

    def test_a_server_error_then_the_file_obeys_the_file(self):
        calls = []

        def answer(path, agent):
            calls.append(path)
            if len(calls) == 1:
                return 503, {}, b"later"
            return 200, {"Content-Type": "text/plain"}, DISALLOW_SECRET.encode()

        site = self.site(answer)
        self.assertEqual(self.rfc(site.url("/secret"))[0], 1)
        calls.clear()
        self.assertEqual(self.rfc(site.url("/jobs"))[0], 0)

    def test_a_server_error_then_a_missing_file_allows(self):
        calls = []

        def answer(path, agent):
            calls.append(path)
            return (502, {}, b"bad") if len(calls) == 1 else (404, {}, b"none")

        site = self.site(answer)
        self.assertEqual(self.rfc(site.url())[0], 0)

    def test_a_timeout_then_success_obeys_the_file(self):
        for path, want in (("/secret", 1), ("/jobs", 0)):
            with self.subTest(path=path):
                answers = [TimeoutError("robots.txt fetch exceeded the time limit"), (DISALLOW_SECRET, 200)]

                def fetch(url, ua, answers=answers, **kw):
                    answer = answers.pop(0)
                    if isinstance(answer, Exception):
                        raise answer
                    return answer

                with mock.patch.object(robots_check, "_fetch", fetch):
                    rc, msg = self.rfc("https://x.example" + path)
                self.assertEqual(rc, want, msg)
                self.assertEqual(answers, [])

    def test_a_timeout_twice_is_unconfirmed(self):
        asked = []

        def fetch(url, ua, **kw):
            asked.append(ua)
            raise TimeoutError("robots.txt fetch exceeded the time limit")

        with mock.patch.object(robots_check, "_fetch", fetch):
            rc, msg = self.rfc("https://x.example/jobs")
        self.assertEqual(rc, 3, msg)
        self.assertEqual(len(asked), 2)

    def test_a_network_failure_twice_is_unconfirmed(self):
        import socket

        with mock.patch("socket.getaddrinfo", side_effect=socket.gaierror("no such name")):
            rc, msg = self.rfc("https://nowhere.example/jobs")
        self.assertEqual(rc, 3, msg)
        self.assertTrue(msg.startswith("UNCONFIRMED"), msg)

    def test_a_dead_port_is_unconfirmed(self):
        site = Site(lambda p, a: (200, {}, b""))
        port = site.port
        site.close()
        rc, msg = self.rfc(f"http://public.test:{port}/jobs")
        self.assertEqual(rc, 3, msg)

    def test_a_pause_comes_before_the_second_ask(self):
        site = self.site(self.text("oops", status=500))
        with mock.patch.object(robots_check.time, "sleep") as sleep:
            self.rfc(site.url())
        sleep.assert_called_once()

    def test_unreadable_answers_are_not_asked_twice(self):
        # An address that is not public, and a rule that is not valid UTF-8, do not change on a second ask.
        site = self.site(lambda p, a: (200, {"Content-Type": "text/plain"}, b"User-agent: *\nDisallow: /caf\xe9\n"))
        with mock.patch.object(robots_check.time, "sleep") as sleep:
            rc, msg = self.rfc(site.url())
        self.assertEqual(rc, 3, msg)
        sleep.assert_not_called()

    def test_an_internal_address_is_unconfirmed_without_a_request(self):
        with mock.patch.object(robots_check, "_public_addresses",
                               mock.Mock(side_effect=RuntimeError(robots_check.INTERNAL))), \
             mock.patch.object(robots_check.subprocess, "run") as run:
            rc, msg = self.rfc("https://intranet.example/jobs")
        self.assertEqual(rc, 3, msg)
        run.assert_not_called()

    def test_a_redirect_loop_is_unconfirmed(self):
        site = self.site(lambda p, a: (302, {"Location": f"http://public.test:{site.port}/robots.txt"}, b""))
        rc, msg = self.rfc(site.url())
        self.assertEqual(rc, 3, msg)

    def test_a_url_that_is_not_http_is_unconfirmed(self):
        self.assertEqual(self.rfc("ftp://x.example/a")[0], 3)

    def test_the_default_mode_keeps_exit_1_for_a_server_error(self):
        site = self.site(self.text("oops", status=500))
        rc, msg = robots_check.gate(site.url())
        self.assertEqual(rc, 1, msg)
        self.assertEqual(len(site.robots_requests), 2)  # one per agent, as before


class TestCommandLine(unittest.TestCase):
    def run_tool(self, *args):
        return subprocess.run(
            [sys.executable, "-c", LOOPBACK_AS_PUBLIC, str(REPO_ROOT / "tools" / "robots_check.py"), *args],
            capture_output=True, text=True, encoding="utf-8", timeout=60)

    def serve(self, answer):
        site = Site(answer)
        self.addCleanup(site.close)
        return site

    def test_exit_codes_in_rfc_mode(self):
        cases = (
            ("allowed", lambda p, a: (200, {}, ALLOW_ALL.encode()), "/jobs", 0),
            ("disallowed", lambda p, a: (200, {}, DISALLOW_SECRET.encode()), "/secret", 1),
            ("html page", lambda p, a: (200, {"Content-Type": "text/html"}, HTML.encode()), "/jobs", 0),
        )
        for name, answer, path, want in cases:
            with self.subTest(name):
                site = self.serve(answer)
                proc = self.run_tool("--rfc9309", f"http://127.0.0.1:{site.port}{path}")
                self.assertEqual(proc.returncode, want, proc.stdout + proc.stderr)

    def test_a_server_error_exits_3_in_rfc_mode_and_1_without_it(self):
        site = self.serve(lambda p, a: (500, {}, b"x"))
        url = f"http://127.0.0.1:{site.port}/jobs"
        proc = self.run_tool("--rfc9309", url)
        self.assertEqual(proc.returncode, 3, proc.stdout + proc.stderr)
        self.assertTrue(proc.stdout.startswith("UNCONFIRMED"), proc.stdout)
        self.assertEqual(self.run_tool(url).returncode, 1)

    def test_usage(self):
        self.assertEqual(self.run_tool("--rfc9309").returncode, 2)
        self.assertEqual(self.run_tool("--nonsense", "https://x.example/").returncode, 2)


if __name__ == "__main__":
    unittest.main()
