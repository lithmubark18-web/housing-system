from __future__ import annotations

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from app.api import app_updates
from app.core.config import settings


def test_app_update_manifest_and_bundle(client, tmp_path, monkeypatch):
    """التحديث التلقائي: بيان حزمة موقّعة + تنزيل الحزمة المشفّرة."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html>ok</html>", encoding="utf-8")
    (dist / "app-version.json").write_text('{"version":"9.9.9"}', encoding="utf-8")
    monkeypatch.setattr(app_updates, "DIST_DIR", dist)
    monkeypatch.setattr(settings, "ota_private_key", pem)
    monkeypatch.setattr(settings, "ota_private_key_file", str(tmp_path / "missing.pem"))
    app_updates._manifest_cache.clear()

    res = client.get("/api/app/manifest")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["version"]
    assert body["url"].endswith("/api/app/bundle")
    # لا حزمة بلا توقيع: بصمة مشفّرة + مفتاح جلسة AES مشفّر.
    assert len(body["checksum"]) == 512
    assert len(body["sessionKey"].split(":")) == 2

    bundle_res = client.get("/api/app/bundle")
    assert bundle_res.status_code == 200, bundle_res.text
    assert "zip" in (bundle_res.headers.get("content-type") or "")
    assert bundle_res.content
