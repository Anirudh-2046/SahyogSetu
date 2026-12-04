"""Optional Groq provider used only after the primary Gemini request fails."""

import logging
import os
import re
from typing import Any, Dict

import httpx

from ...config import settings

logger = logging.getLogger("sahyogsetu.services.llm.groq")
GROQ_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions"


class GroqProviderError(RuntimeError):
    """Provider failure with safe status information for logs and fallback handling."""

    def __init__(self, message: str, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


class GroqService:
    @staticmethod
    def get_api_key() -> str:
        return os.getenv("GROQ_API_KEY", settings.GROQ_API_KEY).strip()

    @staticmethod
    def get_model() -> str:
        return os.getenv("GROQ_MODEL", settings.GROQ_MODEL).strip() or "openai/gpt-oss-120b"

    def is_configured(self) -> bool:
        return bool(self.get_api_key())

    async def generate(
        self,
        contents: str,
        system_instruction: str,
        timeout: float = 25.0,
    ) -> Dict[str, Any]:
        api_key = self.get_api_key()
        model = self.get_model()
        if not api_key:
            raise GroqProviderError("GROQ_API_KEY is not configured")

        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_instruction},
                {"role": "user", "content": contents},
            ],
            "temperature": 0.2,
        }
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                response = await client.post(
                    GROQ_CHAT_COMPLETIONS_URL,
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                    },
                    json=payload,
                )
        except httpx.TimeoutException as exc:
            logger.warning("LLM provider=Groq status=timeout error=request timed out")
            raise GroqProviderError("Groq request timed out") from exc
        except httpx.RequestError as exc:
            logger.warning("LLM provider=Groq status=network_error error=%s", type(exc).__name__)
            raise GroqProviderError("Groq network request failed") from exc

        if not response.is_success:
            try:
                error = response.json().get("error", {})
                description = str(error.get("message") or error.get("code") or "provider request failed")
            except (ValueError, AttributeError):
                description = "provider request failed"
            description = description.replace(api_key, "[REDACTED]")
            description = re.sub(r"\s+", " ", description).strip()[:240]
            logger.warning(
                "LLM provider=Groq status=%d error=%s",
                response.status_code,
                description,
            )
            raise GroqProviderError(description, response.status_code)

        try:
            body = response.json()
            text = body["choices"][0]["message"]["content"]
            used_model = body.get("model") or model
        except (ValueError, KeyError, IndexError, TypeError) as exc:
            logger.warning("LLM provider=Groq status=%d error=invalid response format", response.status_code)
            raise GroqProviderError("Groq returned an invalid response", response.status_code) from exc

        if not isinstance(text, str) or not text.strip():
            logger.warning("LLM provider=Groq status=%d error=empty response", response.status_code)
            raise GroqProviderError("Groq returned an empty response", response.status_code)

        logger.info("LLM provider=Groq status=%d model=%s generation=succeeded", response.status_code, used_model)
        return {"text": text.strip(), "model": used_model}


groq_service = GroqService()
