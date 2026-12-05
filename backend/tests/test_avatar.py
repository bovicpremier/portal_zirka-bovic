import io

from PIL import Image


def _photo(fmt="PNG", size=(800, 600), exif=False):
    img = Image.new("RGB", size, (200, 40, 120))
    buf = io.BytesIO()
    kw = {}
    if exif:
        e = Image.Exif()
        e[0x010F] = "SecretCam"  # Make
        kw["exif"] = e
    img.save(buf, fmt, **kw)
    return buf.getvalue()


def test_upload_shows_everywhere_and_replaces_cleanly(client, world, auth):
    zid = world["companies"]["zirka"].id
    editor = world["users"]["z_editor"]
    r = client.post("/api/auth/me/avatar", headers=auth("z_editor"), files={"file": ("me.jpg", _photo("JPEG", exif=True), "image/jpeg")})
    assert r.status_code == 200, r.text
    url = r.json()["user"]["avatar_url"]
    assert url.startswith("/api/avatars/") and url.endswith(".jpg")

    # Served without a token (img tags can't send one), re-encoded square, metadata stripped.
    img_res = client.get(url)
    assert img_res.status_code == 200 and img_res.headers["content-type"] == "image/jpeg"
    img = Image.open(io.BytesIO(img_res.content))
    assert img.size == (512, 512)
    assert b"SecretCam" not in img_res.content

    # Colleagues see it in the member list.
    members = client.get(f"/api/companies/{zid}/members", headers=auth("z_manager")).json()
    assert next(m for m in members if m["user"]["id"] == editor.id)["user"]["avatar_url"] == url

    # A new photo gets a new address and the old one stops working.
    url2 = client.post("/api/auth/me/avatar", headers=auth("z_editor"), files={"file": ("b.png", _photo(), "image/png")}).json()["user"]["avatar_url"]
    assert url2 != url and client.get(url).status_code == 404 and client.get(url2).status_code == 200

    # Remove.
    r = client.delete("/api/auth/me/avatar", headers=auth("z_editor"))
    assert r.json()["user"]["avatar_url"] is None and client.get(url2).status_code == 404


def test_rejects_non_photos_and_bad_names(client, auth):
    h = auth("z_editor")
    assert client.post("/api/auth/me/avatar", headers=h, files={"file": ("x.pdf", b"%PDF-1.4", "application/pdf")}).status_code == 400
    assert client.post("/api/auth/me/avatar", headers=h, files={"file": ("x.png", b"not really a png", "image/png")}).status_code == 400
    assert client.post("/api/auth/me/avatar", headers=h, files={"file": ("tiny.png", _photo(size=(20, 20)), "image/png")}).status_code == 400
    assert client.post("/api/auth/me/avatar", files={"file": ("me.png", _photo(), "image/png")}).status_code == 401
    assert client.get("/api/avatars/..%2F..%2Fportal.db").status_code == 404
    assert client.get("/api/avatars/" + "0" * 32 + ".jpg").status_code == 404
