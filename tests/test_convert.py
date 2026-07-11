import io

import pillow_heif
from fastapi.testclient import TestClient
from PIL import Image

import backend.app as appmod

pillow_heif.register_heif_opener()

client = TestClient(appmod.app)


def heic_bytes(size=(320, 240)):
    buf = io.BytesIO()
    Image.new("RGB", size, (120, 80, 40)).save(buf, "HEIF")
    return buf.getvalue()


def test_convert_heic_to_jpeg():
    r = client.post("/api/convert-heic", content=heic_bytes())
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/jpeg"
    img = Image.open(io.BytesIO(r.content))
    assert img.format == "JPEG"
    assert img.size == (320, 240)


def test_convert_rejects_garbage():
    r = client.post("/api/convert-heic", content=b"not an image at all")
    assert r.status_code == 415


def test_convert_rejects_empty_body():
    r = client.post("/api/convert-heic", content=b"")
    assert r.status_code == 415
