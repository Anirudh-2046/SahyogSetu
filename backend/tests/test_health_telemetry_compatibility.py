"""Regression test for the FastAPI/OpenTelemetry health-check failure."""

import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from opentelemetry._logs import NoOpLogger

from backend.main import create_app


class _TestLoggerProvider:
    """Minimal provider that enables FastAPI's native request log path."""

    def get_logger(self, name, version=None, schema_url=None, attributes=None):
        return NoOpLogger(name)


class HealthTelemetryCompatibilityTests(unittest.TestCase):
    def test_health_endpoint_returns_200_with_fastapi_logging_enabled(self):
        app = create_app()
        app._telemetry.update(
            {
                "logger_provider": _TestLoggerProvider(),
                "tracing": False,
                "metrics": False,
                "operation_spans": False,
            }
        )

        with (
            patch(
                "backend.main.settings.validate_environment",
                return_value={"valid": True, "errors": [], "warnings": []},
            ),
            patch("backend.main.init_db"),
            patch(
                "backend.services.ingestion.clean_text_corpus.index_clean_text_corpus",
                return_value={
                    "documents_indexed": 0,
                    "chunks_inserted": 0,
                    "documents_already_indexed": 0,
                },
            ),
            patch("backend.api.routes_health.count_news", return_value=0),
            patch("backend.api.routes_health.get_conversations", return_value=[]),
            TestClient(app) as client,
        ):
            response = client.get("/api/health")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "healthy")


if __name__ == "__main__":
    unittest.main()
