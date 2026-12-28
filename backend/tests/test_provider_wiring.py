"""Provider router wiring: Claude and the moderator (fake clients), usage persistence, the admin endpoint, a voice that
degrades to the browser's, and analyses that stay pending and are retried. No API is called.
"""

import asyncio
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import anthropic
import httpx2
import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel, SecretStr
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from tests.fakes import TERMS
from app.analysis.retry import EXPIRE_AFTER, MIN_AGE_SECONDS, retry_pending_once
from app.config import settings
from app.conversation.deps import get_stt_provider, get_tts_provider
from app.llm.base import BaseLLMProvider, RawCompletion
from app.llm.errors import LLMAuthError, LLMOutputError, LLMProviderError, LLMRateLimitError, LLMTimeoutError
from app.llm.factory import get_llm_provider
from app.llm.anthropic_llm import AnthropicProvider
from app.llm.schemas import TutorReply
from app.main import app
from app.providers.errors import LLMExhausted, TTSExhausted
from app.providers.state import CallRecord, get_state
from app.providers.usage import flush_usage, load_baseline, prune_calls
from app.safety.moderation import ClaudeModerator, ModerationUnavailable
from tests.analysis_helpers import ScriptedGrammarLLM, run_analyses
from tests.fakes import FakeSTT, FakeTTS
from tests.test_intent import _conversation, _row
from tests.test_provider_router import StubLLM, ask, llm_chain, make_state
from tests.test_sessions_api import AUDIO, _login, _new_session, _query

REQUEST = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")


def _api_error(cls: type, status: int, *, headers: dict | None = None, message: str = "boom") -> Exception:
    return cls(message, response=httpx2.Response(status, headers=headers or {}, request=REQUEST), body=None)


# --- usage per call: tokens come back with the answer ---------------------------------------------------


class TokenProvider(BaseLLMProvider):
    name, model = "tokens", "tokens-model"

    def __init__(self, answers: list[str], max_retries: int = 2) -> None:
        super().__init__(max_retries=max_retries)
        self.answers = answers

    def _complete(self, prompt: str, system: str | None, response_model: type[BaseModel]) -> RawCompletion:
        return RawCompletion(self.answers.pop(0), prompt_tokens=100, completion_tokens=10)


def test_generate_with_usage_sums_every_attempt_not_only_the_last() -> None:
    provider = TokenProvider(["not json", '{"reply": "hi"}'])

    reply, usage = provider.generate_with_usage("hi", TutorReply)

    assert reply.reply == "hi" and (usage.prompt_tokens, usage.completion_tokens, usage.attempts) == (200, 20, 2)


def test_an_invalid_answer_still_reports_the_tokens_it_spent() -> None:
    provider = TokenProvider(["x", "y", "z"])

    with pytest.raises(LLMOutputError) as info:
        provider.generate_with_usage("hi", TutorReply)

    assert (info.value.prompt_tokens, info.value.completion_tokens) == (300, 30)


# --- Claude -----------------------------------------------------------------------------------------------


def _client(create) -> SimpleNamespace:  # type: ignore[no-untyped-def]
    return SimpleNamespace(messages=SimpleNamespace(create=create))


def _claude(create) -> AnthropicProvider:  # type: ignore[no-untyped-def]
    return AnthropicProvider(SecretStr("k"), "claude-opus-5-6", effort="low", timeout_seconds=5, max_retries=0, client=_client(create))  # type: ignore[arg-type]


def _message(text: str = '{"reply": "hello"}', stop_reason: str = "end_turn") -> SimpleNamespace:
    blocks = [SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text=text)]
    return SimpleNamespace(content=blocks, stop_reason=stop_reason, usage=SimpleNamespace(input_tokens=12, output_tokens=3))


def test_claude_returns_the_answer_and_its_tokens() -> None:
    seen: list[dict] = []

    def create(**kwargs):  # type: ignore[no-untyped-def]
        seen.append(kwargs)
        return _message()

    reply, usage = _claude(create).generate_with_usage("hi", TutorReply, system="be kind")

    assert reply.reply == "hello" and (usage.prompt_tokens, usage.completion_tokens) == (12, 3)
    assert seen[0]["model"] == "claude-opus-5-6" and seen[0]["system"] == "be kind"
    assert "temperature" not in seen[0]  # current Claude models reject it
    assert seen[0]["output_config"]["effort"] == "low" and seen[0]["output_config"]["format"]["type"] == "json_schema"


def test_a_cut_off_answer_is_not_used_and_a_refusal_goes_to_the_next_provider() -> None:
    with pytest.raises(LLMOutputError):
        _claude(lambda **kw: _message(stop_reason="max_tokens")).generate("hi", TutorReply)
    with pytest.raises(LLMProviderError):
        _claude(lambda **kw: _message(stop_reason="refusal")).generate("hi", TutorReply)


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (_api_error(anthropic.AuthenticationError, 401), LLMAuthError),
        (_api_error(anthropic.PermissionDeniedError, 403), LLMAuthError),
        (_api_error(anthropic.RateLimitError, 429), LLMRateLimitError),
        (anthropic.APITimeoutError(request=REQUEST), LLMTimeoutError),
        (_api_error(anthropic.InternalServerError, 503), LLMProviderError),
    ],
)
def test_claude_errors_become_our_typed_errors(error: Exception, expected: type) -> None:
    def create(**kwargs):  # type: ignore[no-untyped-def]
        raise error

    with pytest.raises(expected):
        _claude(create).generate("hi", TutorReply)


def test_claude_rate_limit_carries_the_wait_and_tells_out_of_credit_apart() -> None:
    def busy(**kwargs):  # type: ignore[no-untyped-def]
        raise _api_error(anthropic.RateLimitError, 429, headers={"retry-after": "7"})

    def broke(**kwargs):  # type: ignore[no-untyped-def]
        raise _api_error(anthropic.BadRequestError, 400, message="Your credit balance is too low to access the API")

    with pytest.raises(LLMRateLimitError) as slow:
        _claude(busy).generate("hi", TutorReply)
    with pytest.raises(LLMRateLimitError) as no_credit:
        _claude(broke).generate("hi", TutorReply)

    assert (slow.value.retry_after, slow.value.quota) == (7.0, False)
    assert no_credit.value.quota is True


def test_the_router_treats_a_claude_429_like_any_other_and_moves_on() -> None:
    def busy(**kwargs):  # type: ignore[no-untyped-def]
        raise _api_error(anthropic.RateLimitError, 429)

    assert ask(llm_chain(make_state(), _claude(busy), StubLLM("groq"))) == "from groq"  # type: ignore[arg-type]


# --- moderation with Claude ---------------------------------------------------------------------------------


def _moderator(create) -> ClaudeModerator:  # type: ignore[no-untyped-def]
    return ClaudeModerator("k", "claude-haiku-5-5", 3, client=_client(create))  # type: ignore[arg-type]


def test_the_moderator_answers_one_verdict_per_text_in_one_request() -> None:
    seen: list[dict] = []

    def create(**kwargs):  # type: ignore[no-untyped-def]
        seen.append(kwargs)
        return _message('{"results": [{"index": 1, "categories": []}, {"index": 0, "categories": ["self-harm/intent"]}]}')

    sad, empty, fine = _moderator(create).check(["I want to hurt myself", " ", "Nice weather"])

    assert sad.flagged and sad.self_harm and not empty.flagged and not fine.flagged
    assert len(seen) == 1
    aggregates, calls = get_state().drain()
    assert calls[0]["use"] == "moderation" and calls[0]["cost_usd"] > 0  # it is paid: it counts


def test_moderation_that_was_not_answered_is_never_taken_as_fine() -> None:
    def down(**kwargs):  # type: ignore[no-untyped-def]
        raise anthropic.APITimeoutError(request=REQUEST)

    for create in (
        down,
        lambda **kw: _message("not json"),
        lambda **kw: _message('{"results": []}'),  # a text without its verdict
        lambda **kw: _message(stop_reason="max_tokens"),
    ):
        with pytest.raises(ModerationUnavailable):
            _moderator(create).check(["hi"])


def test_a_text_claude_refuses_to_read_is_flagged() -> None:
    assert _moderator(lambda **kw: _message(stop_reason="refusal")).check(["something awful"])[0].flagged is True


# --- usage is written to the database and read back ---------------------------------------------------------


def _maker(db_path: Path):  # type: ignore[no-untyped-def]
    return async_sessionmaker(create_async_engine(f"sqlite+aiosqlite:///{db_path}"), expire_on_commit=False)


def _usage_rows(db_path: Path) -> list[tuple]:
    return _query(db_path, "select provider, capability, use, requests, rate_limited, prompt_tokens, round(cost_usd, 6) from provider_usage order by provider")


def test_the_flush_writes_the_daily_totals_and_the_call_log_and_adds_up(client: TestClient, db_path: Path) -> None:
    state = make_state(price_anthropic_input_per_m=1000.0, price_anthropic_output_per_m=0.0)
    maker = _maker(db_path)
    llm = llm_chain(state, StubLLM("groq", error=LLMRateLimitError("429")), StubLLM("anthropic", prompt_tokens=500, completion_tokens=0))
    set_call = __import__("app.providers.context", fromlist=["set_call_context"]).set_call_context
    set_call(session_id=5, turn_id=8)
    ask(llm)

    assert asyncio.run(flush_usage(maker, state)) == 2
    ask(llm)
    assert asyncio.run(flush_usage(maker, state)) == 2

    assert _usage_rows(db_path) == [("anthropic", "llm", "conversation", 2, 0, 1000, 1.0), ("groq", "llm", "conversation", 2, 2, 0, 0.0)]
    calls = _query(db_path, "select provider, outcome, fallback_from, session_id, turn_id from provider_calls order by id")
    assert calls[:2] == [("groq", "rate_limited", None, 5, 8), ("anthropic", "ok", "groq", 5, 8)]


def test_a_failed_flush_keeps_the_numbers_for_the_next_one(client: TestClient, db_path: Path) -> None:
    state = make_state()
    ask(llm_chain(state, StubLLM("groq")))

    def broken():  # type: ignore[no-untyped-def]
        raise RuntimeError("database is down")

    assert asyncio.run(flush_usage(broken, state)) == 0  # type: ignore[arg-type]
    assert asyncio.run(flush_usage(_maker(db_path), state)) == 1

    assert _usage_rows(db_path)[0][:4] == ("groq", "llm", "conversation", 1)


def test_after_a_restart_the_counters_and_the_spending_come_back_from_the_database(client: TestClient, db_path: Path) -> None:
    with sqlite3.connect(db_path) as conn:
        for day, provider, capability, requests, cost in (
            ("2026-11-24", "groq", "tts", 5, 0.0),
            ("2026-11-24", "anthropic", "llm", 3, 0.8),
            ("2026-11-02", "anthropic", "llm", 9, 0.2),  # earlier this month: counts for the monthly budget
            ("2026-10-30", "anthropic", "llm", 9, 9.0),  # last month: does not
        ):
            conn.execute(
                "insert into provider_usage (day, provider, capability, use, requests, cost_usd) values (?, ?, ?, 'conversation', ?, ?)",
                (day, provider, capability, requests, cost),
            )
    state = make_state(provider_daily_caps="groq:tts=5", paid_budget_usd=2.0)

    asyncio.run(load_baseline(_maker(db_path), state))

    assert state.cap_reached("groq", "tts") is True  # the 5 requests of today count
    assert state.budget.spent == pytest.approx(1.0) and state.budget.can_spend(0.5) is True and state.budget.can_spend(1.5) is False


def test_the_call_log_is_pruned_after_thirty_days(client: TestClient, db_path: Path) -> None:
    with sqlite3.connect(db_path) as conn:
        for age in (1, 40):
            created = (datetime.now(UTC) - timedelta(days=age)).strftime("%Y-%m-%d %H:%M:%S")
            conn.execute(
                "insert into provider_calls (created_at, capability, use, provider, model, outcome, latency_ms) values (?, 'llm', 'x', 'groq', 'm', 'ok', 1)",
                (created,),
            )

    asyncio.run(prune_calls(_maker(db_path)))

    assert _query(db_path, "select count(*) from provider_calls") == [(1,)]


# --- GET /api/admin/usage -----------------------------------------------------------------------------------


def test_the_admin_endpoint_is_only_for_superusers(client: TestClient, db_path: Path) -> None:
    assert client.get("/api/admin/usage").status_code == 401

    _login(client, "ana")
    assert client.get("/api/admin/usage").status_code == 403  # a normal account

    with sqlite3.connect(db_path) as conn:
        conn.execute('update "user" set is_superuser = 1 where username = ?', ("ana",))
    state = get_state()
    state.record(CallRecord("tts", "conversation", "groq", "orpheus", "ok", 120))
    state.record(CallRecord("llm", "analysis", "anthropic", "claude-opus-5-6", "ok", 800, usage=__import__("app.providers.types", fromlist=["Usage"]).Usage(prompt_tokens=300, completion_tokens=50), cost_usd=0.0003))

    res = client.get("/api/admin/usage")

    assert res.status_code == 200
    body = res.json()
    assert {(p["provider"], p["capability"], p["use"]) for p in body["providers"]} == {("groq", "tts", "conversation"), ("anthropic", "llm", "analysis")}
    assert body["totals"]["requests"] == 2 and body["totals"]["cost_usd"] == pytest.approx(0.0003)
    assert body["budget"]["status"] == "ok" and body["budget"]["limit_usd"] == settings.paid_budget_usd
    assert {"breakers", "daily_caps"} <= set(body)
    assert "api_key" not in str(body).lower() and "secret" not in str(body).lower()  # nothing sensitive in the answer


def test_registration_cannot_make_someone_an_admin(client: TestClient, db_path: Path) -> None:
    res = client.post("/api/auth/register", json={"username": "eve", "email": "eve@example.com", "password": "Passw0rd123", "is_superuser": True, **TERMS})

    assert res.status_code == 201
    assert _query(db_path, "select is_superuser from \"user\" where username = 'eve'") == [(0,)]


# --- no voice at all: the turn is saved without audio ----------------------------------------------------------


class _Tutor:
    def generate(self, prompt: str, response_model: type, *, system: str | None = None):  # type: ignore[no-untyped-def]
        if "communication" in response_model.model_fields:
            return response_model.model_validate(__import__("tests.analysis_helpers", fromlist=["x"]).DEFAULT_JUDGEMENT)
        if "errors" in response_model.model_fields:
            return response_model(errors=[])
        return response_model(reply="That sounds fun!")


def _without_voice(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "sessions_audio_dir", str(tmp_path / "audio"))
    app.dependency_overrides[get_stt_provider] = lambda: FakeSTT([], text="I like trains")
    app.dependency_overrides[get_tts_provider] = lambda: FakeTTS([], error=TTSExhausted("every voice is out"))
    app.dependency_overrides[get_llm_provider] = lambda: _Tutor()


def test_when_every_voice_is_out_the_turn_is_saved_without_audio(
    client: TestClient, db_path: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _without_voice(monkeypatch, tmp_path)
    _login(client, "ana")
    session_id = _new_session(client)

    res = client.post(f"/api/sessions/{session_id}/turns", files=AUDIO)

    assert res.status_code == 201
    body = res.json()
    assert body["reply_text"] == "That sounds fun!" and body["reply_audio_url"] is None  # the browser reads it aloud
    assert _query(db_path, "select reply_audio_path, reply_audio_seconds from turns") == [(None, 0.0)]
    assert client.get(f"/api/sessions/{session_id}/turns/1/reply-audio").status_code == 404
    assert client.get(f"/api/sessions/{session_id}/turns").json()[0]["reply_audio_url"] is None


def test_the_opening_also_degrades_to_no_audio(client: TestClient, db_path: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _without_voice(monkeypatch, tmp_path)
    _login(client, "ana")
    session_id = _new_session(client)

    res = client.post(f"/api/sessions/{session_id}/opening")

    assert res.status_code == 201 and res.json()["reply_audio_url"] is None and res.json()["reply_text"]


# --- analysis with nobody to ask: it stays pending and is retried ---------------------------------------------


class _DeadLLM:
    def generate(self, *args: object, **kwargs: object) -> object:
        raise LLMExhausted("every provider is out", retry_after=60)


def _retry(db_path: Path, llm: object, *, hours: float = 0.0, seconds: float = MIN_AGE_SECONDS + 1) -> int:
    now = datetime.now(UTC) + timedelta(hours=hours, seconds=seconds)
    return asyncio.run(retry_pending_once(_maker(db_path), llm, None, now=now))  # type: ignore[arg-type]


def test_an_analysis_with_every_provider_out_stays_pending_and_does_not_wait_and_retry(
    client: TestClient, db_path: Path, tmp_path: Path, backoff_waits: list[float]
) -> None:
    _login(client, "ana")
    _conversation(db_path, tmp_path)

    run_analyses(db_path, _DeadLLM())  # type: ignore[arg-type]

    assert _row(db_path, "grammar")[0] == "pending"  # not failed: nobody could answer *yet*
    assert _row(db_path, "fluency")[0] == "done"  # what needs no provider is not held back
    assert backoff_waits == []  # no 2/6/18 s of sleeping: the breakers are open


def test_the_retrier_finishes_the_pending_analysis_when_a_provider_is_back(client: TestClient, db_path: Path, tmp_path: Path) -> None:
    _login(client, "ana")
    _conversation(db_path, tmp_path)
    run_analyses(db_path, _DeadLLM())  # type: ignore[arg-type]
    llm = ScriptedGrammarLLM()
    llm.script = [{"errors": [], "intended_text": ""}]

    assert _retry(db_path, llm) == 1

    assert _row(db_path, "grammar")[0] == "done"
    assert _retry(db_path, llm) == 0  # nothing pending any more


def test_a_row_that_was_just_queued_is_left_alone(client: TestClient, db_path: Path, tmp_path: Path) -> None:
    _login(client, "ana")
    _conversation(db_path, tmp_path)
    run_analyses(db_path, _DeadLLM())  # type: ignore[arg-type]

    assert _retry(db_path, _DeadLLM(), seconds=1) == 0  # its own background task may still be running


def test_a_row_still_pending_after_a_day_is_given_up(client: TestClient, db_path: Path, tmp_path: Path) -> None:
    _login(client, "ana")
    _conversation(db_path, tmp_path)
    run_analyses(db_path, _DeadLLM())  # type: ignore[arg-type]

    _retry(db_path, _DeadLLM(), hours=EXPIRE_AFTER.total_seconds() / 3600 + 1)

    status, _, error = _row(db_path, "grammar")
    assert (status, error) == ("failed", "expired")


# --- the API process: startup and shutdown -------------------------------------------------------------------


def test_startup_checks_the_chains_restores_the_counters_and_shutdown_saves_what_is_left(
    client: TestClient, db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app import main

    started: list[str] = []
    checked: list[int] = []

    async def flusher(maker, state) -> None:  # type: ignore[no-untyped-def]
        started.append("flusher")
        await asyncio.sleep(3600)

    async def retrier(maker, get_llm, get_pronunciation) -> None:  # type: ignore[no-untyped-def]
        started.append("retrier")
        await asyncio.sleep(3600)

    monkeypatch.setattr(settings, "background_tasks_enabled", True)
    monkeypatch.setattr(main, "_check_providers", lambda: checked.append(1))
    monkeypatch.setattr(main, "run_flusher", flusher)
    monkeypatch.setattr(main, "run_retrier", retrier)
    monkeypatch.setattr(main, "async_session_maker", _maker(db_path))
    today = datetime.now(UTC).date().isoformat()
    with sqlite3.connect(db_path) as conn:  # Groq already served its 90 voices today, before this restart
        conn.execute("insert into provider_usage (day, provider, capability, use, requests) values (?, 'groq', 'tts', 'conversation', 90)", (today,))
    state = get_state()

    with TestClient(main.app):
        assert state.cap_reached("groq", "tts") is True  # restored from the database
        state.record(CallRecord("llm", "analysis", "groq", "m", "ok", 5))  # recorded just before the shutdown

    assert checked == [1] and sorted(started) == ["flusher", "retrier"]
    assert _query(db_path, "select requests from provider_usage where capability = 'llm'") == [(1,)]  # flushed on the way out


def test_with_background_tasks_off_nothing_is_started(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    from app import main

    called: list[str] = []
    monkeypatch.setattr(main, "_check_providers", lambda: called.append("check"))
    monkeypatch.setattr(settings, "background_tasks_enabled", False)

    with TestClient(main.app):
        pass

    assert called == []
