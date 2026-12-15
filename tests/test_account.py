"""Профиль менеджера: подтверждение нового email."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from support import BASE_URL, FakeClock, add_active_manager, csrf_headers, login_manager, migrate

from logos_backend import clock, mail
from logos_backend.app import app


@pytest.fixture()
def database(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOGOS_DATABASE_PATH", str(tmp_path / "logos.sqlite3"))
    migrate()


@pytest.fixture()
def fake_clock(monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    fake = FakeClock()
    monkeypatch.setattr(clock, "now_seconds", fake.now_seconds)
    return fake


@pytest.fixture()
def sent(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    box: list[tuple[str, str]] = []
    monkeypatch.setattr(mail, "send_email_change", lambda to, token: box.append((to, token)))
    return box


def new_client() -> TestClient:
    return TestClient(app, base_url=BASE_URL)


def test_new_email_works_only_after_confirmation(
    database: None, fake_clock: FakeClock, sent: list[tuple[str, str]]
) -> None:
    add_active_manager("old@example.com", "correct1")
    client = new_client()
    assert login_manager(client, "old@example.com", "correct1").status_code == 200

    response = client.post(
        "/account/email", json={"email": "New@example.com"}, headers=csrf_headers(client)
    )
    assert response.status_code == 202
    assert sent[-1][0] == "New@example.com"
    assert login_manager(new_client(), "new@example.com", "correct1").status_code == 401

    fake_clock.advance(60)


    captured_codes: list[str] = []
    original_send, original_check = mail.send_manager_otp, mail.check_delivery_available

    def capture_otp(recipient: str, code: str) -> None:
        captured_codes.append(code)

    mail.send_manager_otp = capture_otp
    mail.check_delivery_available = lambda: None
    request_client = new_client()
    request_response = request_client.post(
        "/auth/manager/otp/request",
        json={"email": "old@example.com"},
        headers=csrf_headers(request_client),
    )
    mail.send_manager_otp, mail.check_delivery_available = original_send, original_check
    assert request_response.status_code == 202
    assert len(captured_codes) == 1


    anonymous = new_client()
    confirm = anonymous.post(
        "/account/email/confirm", json={"token": sent[-1][1]}, headers=csrf_headers(anonymous)
    )
    rejected_client = new_client()
    rejected_old_code = rejected_client.post(
        "/auth/manager/otp/verify",
        json={"email": "new@example.com", "code": captured_codes[0]},
        headers=csrf_headers(rejected_client),
    )
    assert rejected_old_code.status_code == 401
    assert confirm.status_code == 200
    assert login_manager(new_client(), "new@example.com", "correct1").status_code == 200
    assert login_manager(new_client(), "old@example.com", "correct1").status_code == 401

    reused = anonymous.post(
        "/account/email/confirm", json={"token": sent[-1][1]}, headers=csrf_headers(anonymous)
    )
    assert reused.status_code == 410


def test_email_link_expires_after_24_hours(
    database: None, fake_clock: FakeClock, sent: list[tuple[str, str]]
) -> None:
    add_active_manager("old@example.com", "correct1")
    client = new_client()
    login_manager(client, "old@example.com", "correct1")
    client.post("/account/email", json={"email": "new@example.com"}, headers=csrf_headers(client))

    fake_clock.advance(24 * 60 * 60)
    confirm = client.post(
        "/account/email/confirm", json={"token": sent[-1][1]}, headers=csrf_headers(client)
    )
    assert confirm.status_code == 410
