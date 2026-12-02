import socket

from fastapi.testclient import TestClient

from spatialbridge.app import create_app
from spatialbridge.desktop import bind_socket


def test_desktop_health_precedes_frontend_fallback(tmp_path):
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    (frontend / "index.html").write_text("<html>Desktop</html>")
    with TestClient(create_app(tmp_path / "data", frontend, desktop_instance="test-instance")) as client:
        assert client.get("/api/desktop/health").json() == {"instance": "test-instance"}
        assert client.get("/").text == "<html>Desktop</html>"


def test_desktop_reserves_loopback_port_and_falls_back_when_occupied():
    with bind_socket(0) as first:
        host, port = first.getsockname()
        assert host == "127.0.0.1"
        with bind_socket(port) as second:
            assert second.getsockname()[0] == host
            assert second.getsockname()[1] != port
        with socket.socket() as client:
            client.settimeout(1)
            client.connect((host, port))
