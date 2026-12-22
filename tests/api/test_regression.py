"""API regression tests. These assert the correct behavior."""

from __future__ import annotations

import json
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

from test_backend import BackendApiTests, _json_error


class RegressionApiTests(BackendApiTests):
    """Only the methods defined here should run; inherited cases stay on BackendApiTests."""

    # Bug 4: provider JSON parse error on POST /api/quotes returns 400 Invalid JSON
    def test_provider_json_parse_error_on_quotes_is_not_client_invalid_json(self):
        def boom(url, headers=None):
            raise json.JSONDecodeError("Expecting value", "not-json", 0)

        with patch.object(server_module(), "http_get_json", side_effect=boom):
            status, payload, headers = _json_error(
                "POST",
                self.base + "/api/quotes",
                {
                    "currency": "USD",
                    "quotes": [
                        {"id": "aapl", "provider": "finnhub", "ticker": "AAPL"},
                    ],
                },
            )

        self.assertNotEqual(
            status,
            400,
            "provider JSON parse failures must not be reported as a client 400: %s" % payload,
        )
        self.assertNotEqual(payload.get("error"), "Invalid JSON")
        self.assertIn("json", headers.get("Content-Type", ""))
        if status == 200:
            quotes = payload.get("quotes") or []
            self.assertTrue(quotes)
            self.assertTrue(quotes[0].get("error"))
        else:
            self.assertGreaterEqual(status, 500)

        # A genuinely invalid request body stays a client 400.
        request = urllib.request.Request(
            self.base + "/api/quotes",
            data=b"{not-json",
            method="POST",
        )
        request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                client_status = response.status
                client_payload = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            client_status = exc.code
            client_payload = json.loads(exc.read().decode("utf-8"))
        self.assertEqual(client_status, 400)
        self.assertEqual(client_payload.get("error"), "Invalid JSON")


def server_module():
    import server

    return server


def load_tests(loader, tests, pattern):
    suite = unittest.TestSuite()
    suite.addTest(
        RegressionApiTests(
            "test_provider_json_parse_error_on_quotes_is_not_client_invalid_json"
        )
    )
    return suite


if __name__ == "__main__":
    unittest.main()
