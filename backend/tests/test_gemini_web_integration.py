"""
Tests for SahyogSetu Gemini Web-Grounded Integration, Retries, Fallback Models,
Multilingual Resolution, Markdown Cleaning, and Mode Switching.
"""

import asyncio
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from fastapi.testclient import TestClient
from backend.main import app
from backend.rag.language_detector import language_detector
from backend.services.llm.gemini_web_service import gemini_web_service
from backend.services.sources.source_resolver import source_resolver


def _make_mock_gemini_response(text: str, sources=None, queries=None):
    chunks = []
    for title, uri in (sources or []):
        chunks.append(SimpleNamespace(web=SimpleNamespace(title=title, uri=uri)))
    metadata = SimpleNamespace(
        web_search_queries=queries or ["Multi-State Cooperative Societies Act 2002"],
        grounding_chunks=chunks,
    )
    return SimpleNamespace(
        text=text,
        candidates=[SimpleNamespace(grounding_metadata=metadata)],
    )


def test_missing_api_key_behavior():
    with patch.dict(os.environ, {"GEMINI_API_KEY": "", "CHAT_ANSWER_MODE": "gemini_web"}, clear=False):
        res = asyncio.run(
            gemini_web_service.generate_grounded_answer(
                query="What is a cooperative society?",
                language="en",
                jurisdiction="Central",
            )
        )
        assert res["isError"] is True
        assert res["source_provenance"] == "GEMINI_UNAVAILABLE"
        assert res["uncertainty"]["status"] == "missing_source"
        assert "GEMINI_API_KEY" in res["summary"]
    print("PASS: test_missing_api_key_behavior")


def test_permanent_error_not_retried():
    calls = []

    def _perm_fail(api_key, model, contents, system_instruction, enable_search=True):
        calls.append(model)
        raise RuntimeError("401 UNAUTHENTICATED: API_KEY_INVALID")

    with patch.dict(os.environ, {"GEMINI_API_KEY": "dummy_test_key", "GEMINI_ENABLE_SEARCH": "false"}, clear=False):
        with patch.object(gemini_web_service, "_call_sync", side_effect=_perm_fail):
            res = asyncio.run(
                gemini_web_service.generate_grounded_answer(
                    query="Explain MSCS Act 2002",
                    language="hi",
                    jurisdiction="Central",
                )
            )
            assert res["isError"] is True
            assert res["source_provenance"] == "GEMINI_UNAVAILABLE"
            assert len(calls) == 1, f"Permanent error should not retry, got {len(calls)} calls"
            assert "dummy_test_key" not in res["summary"]
    print("PASS: test_permanent_error_not_retried")


def test_503_retries_and_fallback_model_succeeds():
    calls = []
    ok_resp = SimpleNamespace(
        text="### Cooperative Society\n\nA **cooperative society** is a member-owned enterprise.",
        candidates=[SimpleNamespace(grounding_metadata=None)],
    )

    def _side_effect(api_key, model, contents, system_instruction, enable_search=False):
        calls.append(model)
        if model == "gemini-3.5-flash":
            raise RuntimeError("503 UNAVAILABLE: This model is currently experiencing high demand.")
        if model == "gemini-3.6-flash":
            return ok_resp
        raise RuntimeError("Unexpected model")

    with patch.dict(
        os.environ,
        {
            "GEMINI_API_KEY": "dummy_test_key",
            "GEMINI_MODEL": "gemini-3.5-flash",
            "GEMINI_FALLBACK_MODELS": "gemini-3.6-flash,gemini-3.1-flash-lite",
            "GEMINI_ENABLE_SEARCH": "false",
        },
        clear=False,
    ):
        with patch("backend.services.llm.gemini_web_service.asyncio.sleep", return_value=None):
            with patch.object(gemini_web_service, "_call_sync", side_effect=_side_effect):
                res = asyncio.run(
                    gemini_web_service.generate_grounded_answer(
                        query="What is a cooperative society?",
                        language="en",
                        jurisdiction="Central",
                    )
                )
                assert res.get("isError") is not True
                assert calls.count("gemini-3.5-flash") == 3  # 1 + 2 retries
                assert calls[-1] == "gemini-3.6-flash"
                assert res["retrievalTelemetry"]["model"] == "gemini-3.6-flash"
                assert res["source_provenance"] == "AI_GENERATED_UNGROUNDED"
                assert res["groundingStatus"] == "AI_GENERATED"
                assert res["uncertainty"]["status"] == "none"
    print("PASS: test_503_retries_and_fallback_model_succeeds")


def test_all_models_fail_clean_retry_response():
    def _always_503(api_key, model, contents, system_instruction, enable_search=False):
        raise RuntimeError("503 UNAVAILABLE")

    client = TestClient(app)
    with patch.dict(
        os.environ,
        {
            "GEMINI_API_KEY": "dummy_test_key",
            "GEMINI_MODEL": "gemini-3.5-flash",
            "GEMINI_FALLBACK_MODELS": "gemini-3.6-flash",
            "GEMINI_ENABLE_SEARCH": "false",
        },
        clear=False,
    ):
        with patch("backend.services.llm.gemini_web_service.asyncio.sleep", return_value=None):
            with patch.object(gemini_web_service, "_call_sync", side_effect=_always_503):
                resp = client.post(
                    "/api/chat",
                    json={"query": "What is a cooperative society?", "language": "en", "jurisdiction": "Central"},
                )
                assert resp.status_code == 200
                data = resp.json()["response"]
                assert data["isError"] is True
                assert data["source_provenance"] == "GEMINI_UNAVAILABLE"
                assert "temporarily unavailable" in data["shortAnswer"].lower()
    print("PASS: test_all_models_fail_clean_retry_response")


def test_grounded_response_and_citations_via_chat_api():
    mock_resp = _make_mock_gemini_response(
        text="### Multi-State Co-operative Societies Act, 2002\n\nRequires **50 members** from each of two or more states.",
        sources=[
            ("Ministry of Cooperation", "https://cooperation.gov.in/mscs-act-2002"),
            ("India Code", "https://www.indiacode.nic.in/handle/123456789/2027"),
        ],
        queries=["Multi-State Cooperative Societies Act 2002 registration"],
    )

    client = TestClient(app)
    with patch.dict(
        os.environ,
        {"GEMINI_API_KEY": "dummy_test_key", "CHAT_ANSWER_MODE": "gemini_web", "GEMINI_ENABLE_SEARCH": "true"},
        clear=False,
    ):
        with patch.object(gemini_web_service, "_call_sync", return_value=mock_resp):
            resp = client.post(
                "/api/chat",
                json={
                    "query": "How many members are needed under the Multi-State Cooperative Societies Act, 2002?",
                    "language": "en",
                    "jurisdiction": "Central",
                },
            )
            assert resp.status_code == 200
            data = resp.json()["response"]
            assert data["source_provenance"] == "HYBRID_RAG_WEB_GEMINI"
            assert data["groundingStatus"] == "HYBRID_RAG_WEB_GEMINI"
            assert data["uncertainty"]["status"] == "none"
            assert len(data["citations"]) >= 2
            assert any(c.get("url") == "https://cooperation.gov.in/mscs-act-2002" for c in data["citations"])
            assert data["retrievalTelemetry"]["localSourceCount"] > 0
            assert data["retrievalTelemetry"]["webSearchUsed"] is True
    print("PASS: test_grounded_response_and_citations_via_chat_api")


def test_language_resolution_and_markdown_unescaping():
    assert language_detector.resolve_priority_language("en", "सहकारी समिति क्या है?") == "hi"
    assert language_detector.resolve_priority_language("en", "ਪੰਜਾਬ ਵਿੱਚ ਸਹਿਕਾਰੀ ਸਭਾ ਕਿਵੇਂ ਰਜਿਸਟਰ ਕਰੀਏ?") == "pa"
    assert language_detector.resolve_priority_language("en", "सहकारी संस्था दा पंजीकरण कन्नै च ऐ?") == "doi"
    assert language_detector.resolve_priority_language("doi", "Explain cooperative registration") == "doi"
    assert language_detector.resolve_priority_language("pa", "Explain cooperative registration") == "pa"
    assert language_detector.resolve_priority_language("en", "Explain registration in Dogri") == "doi"
    assert language_detector.resolve_priority_language("en", "What is a cooperative society?") == "en"

    cleaned = gemini_web_service._clean_markdown_output(r"\#\#\# Title" + "\n" + r"\*\*Bold\*\*" + "\n" + r"\> Quote")
    assert cleaned == "### Title\n**Bold**\n> Quote"
    print("PASS: test_language_resolution_and_markdown_unescaping")


def test_legal_system_instruction_and_timeout_and_invalid_request():
    inst = gemini_web_service._build_system_instruction("en", "Central", enable_search=False)
    assert "International Cooperative Alliance (ICA) 1995" in inst
    assert "Rajendra N. Shah (2021)" in inst
    assert "Article 19(1)(c)" in inst and "Article 43B" in inst
    assert "limited or unlimited" in inst

    dogri_inst = gemini_web_service._build_system_instruction("doi", "jk", enable_search=False)
    assert "Devanagari script (डोगरी)" in dogri_inst
    assert "NEVER Takri/Dogra Akkhar" in dogri_inst

    # Timeout handling
    with patch.dict(os.environ, {"GEMINI_API_KEY": "dummy_test_key", "GEMINI_ENABLE_SEARCH": "false", "GEMINI_FALLBACK_MODELS": ""}, clear=False):
        with patch("backend.services.llm.gemini_web_service.asyncio.sleep", return_value=None):
            with patch.object(gemini_web_service, "_call_sync", side_effect=asyncio.TimeoutError()):
                res = asyncio.run(gemini_web_service.generate_grounded_answer("What is KCC?", "en", "Central"))
                assert res["isError"] is True
                assert "timed out" in res["shortAnswer"].lower()

    # Invalid empty query rejected by FastAPI validation (422)
    client = TestClient(app)
    bad = client.post("/api/chat", json={"query": "", "language": "en", "jurisdiction": "Central"})
    assert bad.status_code == 422
    print("PASS: test_legal_system_instruction_and_timeout_and_invalid_request")


def test_mode_switching_rag_and_hybrid():
    res_rag = asyncio.run(
        source_resolver.resolve_query_async(
            query="What is the capital of Mars?",
            language="en",
            jurisdiction="Central",
            mode="rag",
        )
    )
    assert res_rag.get("category") == "OUT_OF_SCOPE"

    mock_resp = _make_mock_gemini_response(
        text="Web-assisted hybrid answer for cooperative governance.",
        sources=[("Cooperation Portal", "https://cooperation.gov.in")],
    )
    with patch.dict(os.environ, {"GEMINI_API_KEY": "dummy_test_key", "GEMINI_ENABLE_SEARCH": "true"}, clear=False):
        with patch.object(gemini_web_service, "_call_sync", return_value=mock_resp):
            res_hybrid = asyncio.run(
                source_resolver.resolve_query_async(
                    query="What are recent PACS computerisation updates?",
                    language="en",
                    jurisdiction="Central",
                    mode="hybrid",
                )
            )
            assert res_hybrid["source_provenance"] == "HYBRID_RAG_WEB_GEMINI"
            assert len(res_hybrid["citations"]) >= 1
            assert res_hybrid["retrievalTelemetry"]["localSourceCount"] > 0
    print("PASS: test_mode_switching_rag_and_hybrid")


if __name__ == "__main__":
    test_missing_api_key_behavior()
    test_permanent_error_not_retried()
    test_503_retries_and_fallback_model_succeeds()
    test_all_models_fail_clean_retry_response()
    test_grounded_response_and_citations_via_chat_api()
    test_language_resolution_and_markdown_unescaping()
    test_legal_system_instruction_and_timeout_and_invalid_request()
    test_mode_switching_rag_and_hybrid()
    print("ALL GEMINI INTEGRATION TESTS PASSED!")
