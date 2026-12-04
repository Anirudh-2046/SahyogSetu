"""Focused tests for Gemini-primary, Groq-secondary grounded generation."""

import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from backend.rag.rag_pipeline import rag_pipeline
from backend.services.llm.gemini_web_service import gemini_web_service
from backend.services.llm.groq_service import groq_service
from backend.config import Settings
from backend.services.sources.source_resolver import source_resolver


LOCAL_SOURCE = {
    "title": "Multi-State Co-operative Societies Act, 2002",
    "section": "Section 39",
    "jurisdiction": "Central",
    "page": 22,
}


def _gemini_response(text="Gemini legal answer"):
    return SimpleNamespace(text=text, candidates=[])


def _gemini_failure(*_args, **_kwargs):
    return None, None, RuntimeError("503 UNAVAILABLE")


class GroqProviderFallbackTests(unittest.TestCase):
    def test_groq_model_defaults_to_120b_and_remains_configurable(self):
        with patch.dict("os.environ", {}, clear=True):
            self.assertEqual(Settings().GROQ_MODEL, "openai/gpt-oss-120b")
        with patch.dict("os.environ", {"GROQ_MODEL": "custom/model"}):
            self.assertEqual(groq_service.get_model(), "custom/model")

    def test_gemini_success_does_not_call_groq_and_missing_groq_is_optional(self):
        with patch.dict("os.environ", {"GEMINI_API_KEY": "test-key", "GROQ_API_KEY": "", "GEMINI_ENABLE_SEARCH": "false"}):
            with patch.object(gemini_web_service, "_call_with_fallback", new=AsyncMock(return_value=(_gemini_response(), "gemini-test", None))):
                with patch.object(groq_service, "generate", new=AsyncMock()) as groq_call:
                    result = asyncio.run(gemini_web_service.generate_grounded_answer(
                        "What does Section 39 say?", "en", "central", rag_context="Section 39 evidence",
                        local_sources=[LOCAL_SOURCE],
                    ))
        self.assertIsNot(result.get("isError"), True)
        self.assertEqual(result["retrievalTelemetry"]["provider"], "gemini")
        self.assertEqual(result["citations"], [LOCAL_SOURCE])
        groq_call.assert_not_awaited()


    def test_gemini_provider_error_sends_same_local_context_to_groq_and_preserves_sources(self):
        observed = {}

        async def groq_generate(**kwargs):
            observed.update(kwargs)
            return {"text": "Grounded Groq answer", "model": "openai/gpt-oss-120b"}

        with patch.dict("os.environ", {"GEMINI_API_KEY": "test-key", "GROQ_API_KEY": "test-groq-key", "GEMINI_ENABLE_SEARCH": "false"}):
            with patch.object(gemini_web_service, "_call_with_fallback", new=AsyncMock(side_effect=_gemini_failure)):
                with patch.object(groq_service, "generate", new=AsyncMock(side_effect=groq_generate)) as groq_call:
                    result = asyncio.run(gemini_web_service.generate_grounded_answer(
                        "What does Section 39 say?", "en", "central", rag_context="Section 39 exact retrieved evidence",
                        local_sources=[LOCAL_SOURCE],
                    ))

        self.assertIn("Section 39 exact retrieved evidence", observed["contents"])
        self.assertIn("Selected user jurisdiction: central.", observed["system_instruction"])
        groq_call.assert_awaited_once()
        self.assertEqual(result["plainExplanation"], "Grounded Groq answer")
        self.assertEqual(result["citations"], [LOCAL_SOURCE])
        self.assertEqual(result["retrievalTelemetry"]["provider"], "groq")
        self.assertTrue(result["retrievalTelemetry"]["providerFallbackUsed"])
        self.assertEqual(result["retrievalTelemetry"]["model"], "openai/gpt-oss-120b")


    def test_both_providers_fail_returns_user_facing_error(self):
        with patch.dict("os.environ", {"GEMINI_API_KEY": "test-key", "GROQ_API_KEY": "test-groq-key", "GEMINI_ENABLE_SEARCH": "false"}):
            with patch.object(gemini_web_service, "_call_with_fallback", new=AsyncMock(side_effect=_gemini_failure)):
                with patch.object(groq_service, "generate", new=AsyncMock(side_effect=RuntimeError("provider unavailable"))):
                    result = asyncio.run(gemini_web_service.generate_grounded_answer(
                        "What does Section 39 say?", "en", "central", rag_context="retrieved legal evidence",
                        local_sources=[LOCAL_SOURCE],
                    ))
        self.assertIs(result["isError"], True)
        self.assertEqual(result["source_provenance"], "GEMINI_UNAVAILABLE")
        self.assertIn("temporarily unavailable", result["shortAnswer"].lower())
        self.assertNotIn("test-key", result["shortAnswer"])
        self.assertNotIn("test-groq-key", result["shortAnswer"])


    def test_groq_fallback_requires_verified_local_evidence(self):
        with patch.dict("os.environ", {"GEMINI_API_KEY": "test-key", "GROQ_API_KEY": "test-groq-key", "GEMINI_ENABLE_SEARCH": "false"}):
            with patch.object(gemini_web_service, "_call_with_fallback", new=AsyncMock(side_effect=_gemini_failure)):
                with patch.object(groq_service, "generate", new=AsyncMock()) as groq_call:
                    result = asyncio.run(gemini_web_service.generate_grounded_answer(
                        "What does Section 39 say?", "en", "central",
                    ))
        self.assertIs(result["isError"], True)
        groq_call.assert_not_awaited()


    def test_missing_retrieval_evidence_abstains_without_calling_either_provider(self):
        async def unexpected_gemini(**_kwargs):
            raise AssertionError("Gemini must not be called without retrieved evidence")

        async def unexpected_groq(**_kwargs):
            raise AssertionError("Groq must not be called without retrieved evidence")

        with patch.object(rag_pipeline, "retrieve_for_generation", return_value={
            "status": "no_evidence", "jurisdiction": "central", "sources": [],
        }), patch.object(gemini_web_service, "generate_grounded_answer", new=unexpected_gemini), \
             patch.object(groq_service, "generate", new=unexpected_groq):
            result = asyncio.run(source_resolver.resolve_query_async(
                "What does unsupported Section 999 say?", "en", "central", mode="gemini_web",
            ))

        self.assertEqual(result["source_provenance"], "INSUFFICIENT_VERIFIED_EVIDENCE")
        self.assertEqual(result["citations"], [])


if __name__ == "__main__":
    unittest.main()
