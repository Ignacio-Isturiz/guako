import re
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


# Lo mismo que exige py_vapid al firmar: "mailto:alguien@dominio" o "https://dominio"
VAPID_SUBJECT_RE = re.compile(r"^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https://[^\s/]+\.[^\s]+)$", re.IGNORECASE)


def normalize_vapid_subject(value: str) -> str:
    """Arregla los descuidos típicos al pegarlo en el hosting: comillas, <>, espacios, sin "mailto:"."""
    value = value.strip().strip("\"'<>").strip()
    value = re.sub(r"^mailto:\s*", "mailto:", value, flags=re.IGNORECASE)
    if value and "@" in value and not value.lower().startswith(("mailto:", "https://")):
        value = f"mailto:{value}"
    return value


def parse_order(value: str) -> list[str]:
    return [name.strip().lower() for name in value.split(",") if name.strip()]


def _check_order(value: str, allowed: set[str]) -> str:
    names = parse_order(value)
    if "openai" in names:
        # Retired provider. A deployment whose variables still name it must start anyway: Claude takes its place
        # where it can (text), and it is dropped where Anthropic has no service (speech).
        names = [("anthropic" if "anthropic" in allowed else "") if n == "openai" else n for n in names]
        names = [n for i, n in enumerate(names) if n and not (n == "anthropic" and "anthropic" in names[:i])]
    if not names:
        raise ValueError("the provider order is empty")
    unknown = [n for n in names if n not in allowed]
    if unknown:
        raise ValueError(f"unknown provider {unknown}; allowed: {sorted(allowed)}")
    if len(set(names)) != len(names):
        raise ValueError("a provider appears twice in the order")
    return ",".join(names)


def parse_caps(value: str) -> dict[tuple[str, str], int]:
    """"groq:tts=90,gemini:llm=500" -> {("groq", "tts"): 90, ("gemini", "llm"): 500}."""
    caps: dict[tuple[str, str], int] = {}
    for item in (part.strip() for part in value.split(",") if part.strip()):
        try:
            key, count = item.split("=")
            provider, capability = key.split(":")
            number = int(count)
        except ValueError as exc:
            raise ValueError(f"bad cap '{item}': use provider:capability=count") from exc
        if capability.strip().lower() not in {"llm", "stt", "tts"} or number < 1:
            raise ValueError(f"bad cap '{item}': capability is llm, stt or tts and the count at least 1")
        caps[(provider.strip().lower(), capability.strip().lower())] = number
    return caps


class Settings(BaseSettings):
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

    # Firma de los tokens de sesión. CÁMBIALA en producción (ver .env.example).
    secret: str = "cambia-esto-en-produccion"
    database_url: str = "sqlite+aiosqlite:///./guako.db"
    # La cookie de sesión solo viaja por HTTPS cuando esto es True (activarlo en producción)
    cookie_secure: bool = False
    session_seconds: int = 60 * 60 * 24 * 14  # 14 días

    # --- LLM providers -------------------------------------------------
    # API keys are SecretStr so they never show up in repr(), logs or tracebacks.
    gemini_api_key: SecretStr | None = None
    groq_api_key: SecretStr | None = None
    gemini_model: str = "gemini-3.5-flash-lite"
    groq_model: str = "openai/gpt-oss-20b"
    # Reasoning effort of the Groq model in the CONVERSATION chain only (gpt-oss: low, medium, high).
    # "low" keeps the learner waiting less; the background analysis keeps the model default.
    # Empty = do not send it (needed for a Groq model without reasoning).
    groq_conversation_reasoning_effort: str = "low"
    llm_temperature: float = Field(default=0.2, ge=0.0, le=2.0)
    # Per-call timeout in seconds.
    llm_timeout_seconds: float = Field(default=30.0, gt=0)
    # Extra attempts after the first one when the output fails validation.
    llm_max_retries: int = Field(default=2, ge=0, le=10)

    # --- RAG: grammar rules found with embeddings (Gemini; reuses gemini_api_key; needs PostgreSQL + pgvector) ----
    embedding_model: str = "gemini-embedding-001"
    # Changing it means a new migration (the column has this size) and re-indexing every rule.
    embedding_dimensions: int = Field(default=768, ge=64, le=3072)
    embedding_timeout_seconds: float = Field(default=10.0, gt=0)
    # Below this cosine similarity the best rule is not shown: a wrong rule is worse than none.
    # 0.70 comes from the rag eval (python -m scripts.run_evals rag) on evals/rag (60 cases): 98% of the shown rules were the expected one,
    # 93% of the cases with a rule got it, 0 of 6 cases without a rule got a wrong one. Only 6 such cases: re-run
    # it when the corpus or the embedding model changes.
    rag_min_similarity: float = Field(default=0.70, ge=0.0, le=1.0)

    # Memory (error_events): a mistake with no rule counts as "the same" as an earlier one only above this cosine
    # similarity. Measured on 8 pairs with real embeddings: the same mistake in other sentences scored 0.80-0.83,
    # different mistakes of the same type 0.58-0.62. A small sample, not real learners: re-check it with real data.
    memory_min_similarity: float = Field(default=0.72, ge=0.0, le=1.0)

    # Generated exercises (app/exercises/generated.py): when a learner is running out of exercises they have not seen
    # for a rule, the analysis LLM writes more in the background; each one is checked with the grammar analyser first.
    exercises_generation_enabled: bool = True
    exercises_low_water: int = Field(default=2, ge=1)  # fewer unseen exercises than this for a rule: write more
    exercises_max_generated_per_rule: int = Field(default=30, ge=1)  # the pool of a rule never grows past this
    exercises_daily_generation_limit: int = Field(default=90, ge=1)  # accepted exercises per day, whole app
    exercises_generation_cooldown_seconds: float = Field(default=900.0, ge=0)  # between two tries for the same rule

    # --- Speech-to-text (Groq-hosted Whisper; reuses groq_api_key) ----
    # turbo: much faster than whisper-large-v3 and nearly as accurate in English; the learner is waiting.
    stt_model: str = "whisper-large-v3-turbo"
    # ISO-639-1 language hint sent to Whisper (the tutor listens to English). Empty = auto-detect.
    stt_language: str = "en"
    # Per-request timeout in seconds.
    stt_timeout_seconds: float = Field(default=10.0, gt=0)

    # --- Provider router: which provider serves each capability, in order ----
    # Names separated by commas; the first one that is healthy, within quota and (if paid) within the
    # budget answers, the next ones are the backup. A provider without an API key is skipped with a warning.
    # Free: groq, gemini. Paid: anthropic (text only: Anthropic has no speech-to-text or text-to-speech API).
    llm_conversation_order: str = "anthropic,groq,gemini"  # latency matters
    llm_analysis_order: str = "anthropic,groq,gemini"  # background
    stt_order: str = "groq"
    # Groq Orpheus: 100 requests a day for the whole organisation. When it runs out the browser's voice reads the reply.
    tts_order: str = "groq"
    # Stop using a provider for a capability after this many requests a day, before it answers 429
    # ("provider:capability=count,..."; capability = llm, stt or tts). Cache hits do not count.
    provider_daily_caps: str = "groq:tts=90"

    # Circuit breaker, one per (provider, capability).
    breaker_failure_threshold: int = Field(default=3, ge=1)  # consecutive 429/503/timeouts that open it
    breaker_cooldown_seconds: float = Field(default=30.0, gt=0)  # first wait; doubles each time it re-opens
    breaker_max_cooldown_seconds: float = Field(default=600.0, gt=0)
    # A 429 that asks to wait longer than this means "quota spent": open at once for that long.
    breaker_quota_wait_seconds: float = Field(default=60.0, gt=0)
    breaker_max_open_seconds: float = Field(default=3600.0, gt=0)  # also used after an auth error

    # Spending cap for paid providers (USD, estimated by us, not Anthropic's invoice). 0 disables paid providers.
    paid_budget_usd: float = Field(default=5.0, ge=0)
    paid_budget_period: Literal["day", "month", "total"] = "month"
    paid_budget_warn_fraction: float = Field(default=0.8, gt=0, le=1)
    # Claude (Anthropic): see paid_budget_usd. Effort = how much it thinks (low, medium, high, xhigh, max).
    anthropic_api_key: SecretStr | None = None
    anthropic_model: str = "claude-haiku-5-5"
    anthropic_conversation_effort: Literal["low", "medium", "high", "xhigh", "max"] = "low"  # the learner is waiting
    anthropic_analysis_effort: Literal["low", "medium", "high", "xhigh", "max"] = "medium"
    # USD per million tokens. Empty = the list price of the model (app/providers/pricing.py).
    price_anthropic_input_per_m: float | None = None
    price_anthropic_output_per_m: float | None = None
    # Background jobs of the API process (usage flush, retry of pending analyses). Off in tests.
    background_tasks_enabled: bool = True

    # --- Text-to-speech (Groq-hosted Orpheus; reuses groq_api_key) ----
    tts_model: str = "canopylabs/orpheus-v1-english"
    tts_voice: str = "hannah"
    tts_timeout_seconds: float = Field(default=10.0, gt=0)
    tts_cache_dir: str = "cache/tts"

    # --- Azure Speech (Pronunciation Assessment; free F0 plan) ----
    azure_speech_key: SecretStr | None = None
    azure_speech_region: str = ""  # e.g. "brazilsouth"; the REST hosts are built from it
    azure_speech_timeout_seconds: float = Field(default=20.0, gt=0)

    # --- Safety: moderation, prompt injection and legal consent ----
    # A small Claude model classifies the texts (reuses anthropic_api_key). Without that key moderation is off.
    moderation_enabled: bool = True
    moderation_model: str = "claude-haiku-5-5"
    moderation_timeout_seconds: float = Field(default=3.0, gt=0)
    # When the moderation service fails: False = the turn goes on unchecked (logged); True = the safe reply is used.
    moderation_fail_closed: bool = False
    # Version of the Terms and Privacy Policy the learner must have accepted (the date the frontend shows).
    legal_version: str = "2026-11-26"

    # --- Observability (Langfuse Cloud) ----
    # Without both keys tracing is off: nothing is sent and the app works the same.
    langfuse_public_key: SecretStr | None = None
    langfuse_secret_key: SecretStr | None = None
    langfuse_base_url: str = "https://cloud.langfuse.com"  # EU; US: https://us.cloud.langfuse.com
    langfuse_environment: str = "development"  # lets one project tell dev traces from production ones
    # Fraction of traces sent (1.0 = all). Lower it if the free quota runs short.
    langfuse_sample_rate: float = Field(default=1.0, ge=0.0, le=1.0)
    # False = traces keep timings, models, tokens and costs but no prompts, transcripts or answers.
    langfuse_capture_content: bool = True

    # --- Conversation ----
    # Where uploaded user audio (with consent) and tutor reply audio are written.
    sessions_audio_dir: str = "output/sessions"
    # Largest accepted turn upload.
    max_turn_audio_bytes: int = 10 * 1024 * 1024
    # Product rule: audio minutes (learner + tutor) a user can use per day.
    daily_limit_minutes: int = Field(default=20, gt=0)

    @field_validator("llm_conversation_order", "llm_analysis_order")
    @classmethod
    def _check_llm_order(cls, value: str) -> str:
        return _check_order(value, {"groq", "gemini", "anthropic"})

    @field_validator("stt_order", "tts_order")
    @classmethod
    def _check_speech_order(cls, value: str) -> str:
        return _check_order(value, {"groq"})

    @field_validator("provider_daily_caps")
    @classmethod
    def _check_caps(cls, value: str) -> str:
        parse_caps(value)
        return value

    # --- Web Push: recordatorio diario de racha en la web instalada (app/push.py) ----
    # La app nativa usa notificaciones locales; la web instalada no puede programarlas, así que el backend
    # se las envía. Claves VAPID: python -m scripts.vapid_keys. Sin las tres, no se envía nada.
    vapid_public_key: str = ""  # base64url sin relleno: se le entrega al navegador
    vapid_private_key: SecretStr | None = None  # base64url sin relleno (la misma pareja)
    vapid_subject: str = ""  # "mailto:alguien@dominio" o "https://…": los servicios de push la piden
    push_check_seconds: float = Field(default=300.0, gt=0)  # cada cuánto se buscan recordatorios pendientes
    # Token para POST /api/push/run (un cron externo despierta el servidor, p. ej. si el hosting lo duerme).
    # Vacío = ese endpoint no existe (404).
    push_cron_token: SecretStr | None = None

    @field_validator("vapid_subject")
    @classmethod
    def _normalize_vapid_subject(cls, value: str) -> str:
        return normalize_vapid_subject(value)

    @property
    def push_configured(self) -> bool:
        """Hay claves VAPID (aunque el subject esté mal): sirve para avisar en el arranque."""
        private = self.vapid_private_key.get_secret_value().strip() if self.vapid_private_key else ""
        return bool(self.vapid_public_key.strip() and private)

    @property
    def vapid_subject_valid(self) -> bool:
        return bool(VAPID_SUBJECT_RE.match(self.vapid_subject))

    @property
    def push_enabled(self) -> bool:
        return self.push_configured and self.vapid_subject_valid

    @property
    def langfuse_enabled(self) -> bool:
        keys = (self.langfuse_public_key, self.langfuse_secret_key)
        return all(key is not None and key.get_secret_value().strip() for key in keys)

    @property
    def daily_caps(self) -> dict[tuple[str, str], int]:
        return parse_caps(self.provider_daily_caps)

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")


settings = Settings()
