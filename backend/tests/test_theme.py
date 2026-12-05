from datetime import date

from app.services.theme import in_season


def test_season_window():
    assert in_season(date(2026, 12, 1)) and in_season(date(2026, 12, 25)) and in_season(date(2027, 1, 6))
    assert not in_season(date(2027, 1, 7)) and not in_season(date(2026, 11, 30)) and not in_season(date(2026, 7, 1))


def test_super_admin_controls_theme(client, auth):
    assert client.get("/api/theme").json() == {"season": None}  # off until the admin switches it on
    assert client.put("/api/admin/theme", headers=auth("z_admin"), json={"mode": "on"}).status_code == 403  # company admins can't
    assert client.put("/api/admin/theme", headers=auth("super"), json={"mode": "party"}).status_code == 422

    assert client.put("/api/admin/theme", headers=auth("super"), json={"mode": "on"}).json() == {"mode": "on", "season": "christmas"}
    assert client.get("/api/theme").json() == {"season": "christmas"}  # public, for the sign-in page
    assert client.get("/api/auth/me", headers=auth("z_editor")).json()["theme"]["season"] == "christmas"

    assert client.put("/api/admin/theme", headers=auth("super"), json={"mode": "off"}).json()["season"] is None
    assert client.get("/api/theme").json() == {"season": None}
