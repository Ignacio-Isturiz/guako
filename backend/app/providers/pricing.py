"""Estimated cost in USD of each provider call (our estimate, not Anthropic's invoice).

Only text is paid: tokens as the API reports them (thinking included) x the price per million of the model.
Free providers (Groq, Gemini) cost 0 here: their limits are quotas, tracked by the daily counters.
"""

from app.config import Settings
from app.providers.types import Usage

PAID_PROVIDERS = frozenset({"anthropic"})
# List prices, USD per million tokens (input, output). Source: platform.claude.com, December 2026.
MODEL_PRICES: dict[str, tuple[float, float]] = {
    "claude-opus-5-6": (4.0, 20.0),
    "claude-sonnet-5-6": (2.0, 10.0),
    "claude-haiku-5-5": (0.10, 0.50),  # prompts up to 100K tokens; ours are far shorter
}
_UNKNOWN_MODEL_PRICE = (10.0, 50.0)  # not in the table: assume the dearest, so the cap still protects
_ESTIMATED_COMPLETION_TOKENS = 600


def is_paid(provider: str) -> bool:
    return provider in PAID_PROVIDERS


def token_cost(model: str, prompt_tokens: int, completion_tokens: int) -> float:
    price_in, price_out = MODEL_PRICES.get(model, _UNKNOWN_MODEL_PRICE)
    return (prompt_tokens * price_in + completion_tokens * price_out) / 1_000_000


class Pricing:
    def __init__(self, cfg: Settings) -> None:
        self._cfg = cfg

    def cost(self, provider: str, capability: str, usage: Usage) -> float:
        """What a finished call cost."""
        if capability != "llm" or not is_paid(provider) or usage.from_cache:
            return 0.0
        cfg = self._cfg
        list_in, list_out = MODEL_PRICES.get(cfg.anthropic_model, _UNKNOWN_MODEL_PRICE)
        price_in = list_in if cfg.price_anthropic_input_per_m is None else cfg.price_anthropic_input_per_m
        price_out = list_out if cfg.price_anthropic_output_per_m is None else cfg.price_anthropic_output_per_m
        return (usage.prompt_tokens * price_in + usage.completion_tokens * price_out) / 1_000_000

    # --- before the call, to keep a big one from overshooting the budget ---------------------------

    def estimate_llm(self, provider: str, prompt_chars: int) -> float:
        usage = Usage(prompt_tokens=prompt_chars // 4, completion_tokens=_ESTIMATED_COMPLETION_TOKENS)
        return self.cost(provider, "llm", usage)

    def estimate_stt(self, provider: str) -> float:
        return self.cost(provider, "stt", Usage())

    def estimate_tts(self, provider: str, text: str) -> float:
        return self.cost(provider, "tts", Usage())
