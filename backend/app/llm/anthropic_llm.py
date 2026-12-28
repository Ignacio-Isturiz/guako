import anthropic
from pydantic import BaseModel, SecretStr

from app.llm.base import BaseLLMProvider, RawCompletion
from app.llm.errors import (
    LLMAuthError,
    LLMProviderError,
    LLMRateLimitError,
    LLMTimeoutError,
)
from app.providers.util import retry_after_seconds

# Room for the model's thinking plus the JSON answer (both count towards this limit).
MAX_TOKENS = 16_000


def is_out_of_credit(exc: anthropic.APIStatusError) -> bool:
    """The account has no credit left: waiting a minute will not help."""
    return exc.status_code == 402 or "credit balance" in str(exc).lower()


class AnthropicProvider(BaseLLMProvider):
    """Claude through the Messages API with structured output. Paid: tracked against the spending cap by the router.

    There is no temperature: current Claude models reject it. ``effort`` decides how much the model thinks.
    """

    name = "anthropic"

    def __init__(
        self,
        api_key: SecretStr,
        model: str,
        *,
        effort: str,
        timeout_seconds: float,
        max_retries: int = 2,
        client: anthropic.Anthropic | None = None,
    ) -> None:
        super().__init__(max_retries=max_retries)
        self.model = model
        self._effort = effort
        # SDK-level retries are off: our own loop owns retry policy, and a hidden retry on 429 would
        # hide quota errors from the router and multiply latency.
        self._client = client or anthropic.Anthropic(api_key=api_key.get_secret_value(), timeout=timeout_seconds, max_retries=0)

    def _complete(self, prompt: str, system: str | None, response_model: type[BaseModel]) -> RawCompletion:
        # transform_schema drops what structured output cannot enforce (lengths...); Pydantic still checks it.
        output = {"effort": self._effort, "format": {"type": "json_schema", "schema": anthropic.transform_schema(response_model)}}
        try:
            response = self._client.messages.create(
                model=self.model,
                max_tokens=MAX_TOKENS,
                messages=[{"role": "user", "content": prompt}],
                output_config=output,  # type: ignore[arg-type]
                **({"system": system} if system else {}),
            )
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as exc:
            raise LLMAuthError("Anthropic rejected the API key or denied access") from exc
        except anthropic.RateLimitError as exc:
            raise LLMRateLimitError("Anthropic rate limit exceeded", retry_after=retry_after_seconds(exc)) from exc
        except anthropic.APITimeoutError as exc:
            raise LLMTimeoutError("Anthropic timed out") from exc
        except anthropic.APIStatusError as exc:
            if is_out_of_credit(exc):
                raise LLMRateLimitError("Anthropic account is out of credit", quota=True) from exc
            raise LLMProviderError(f"Anthropic request failed: {type(exc).__name__} (HTTP {exc.status_code})") from exc
        except anthropic.APIError as exc:
            raise LLMProviderError(f"Anthropic request failed: {type(exc).__name__}") from exc

        if response.stop_reason == "refusal":
            raise LLMProviderError("Anthropic declined to answer")  # the router asks the next provider
        # The answer can start with thinking blocks. Cut off or off-schema (any other stop reason): discard it, the
        # empty text fails validation and the shared loop asks again.
        text = next((b.text for b in reversed(response.content) if b.type == "text"), "") if response.stop_reason == "end_turn" else ""
        return RawCompletion(text=text, prompt_tokens=response.usage.input_tokens, completion_tokens=response.usage.output_tokens)
