"""从网关入口验证路径分流和请求 ID，不依赖演示账号。"""

import re

import pytest


def test_gateway_health(http):
    assert http.get("/healthz").status_code == 204


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/internal"),
        ("GET", "/internal/v1/users"),
        ("POST", "/internal/v1/blocks"),
        ("GET", "/ops"),
        ("GET", "/ops/m1/unknown"),
    ],
)
def test_gateway_rejects_reserved_paths(http, method, path):
    assert http.request(method, path).status_code == 404


@pytest.mark.parametrize("path", ["/api", "/api/", "/api/v1/unknown", "/api/v1/notifications-extra"])
def test_unknown_api_returns_json_not_frontend(http, path):
    response = http.get(path, headers={"X-Request-ID": "gateway-404"})
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    body = response.json()
    assert body["code"] == "NOT_FOUND"
    assert body["request_id"] == "gateway-404"
    assert response.headers.get_list("X-Request-ID") == ["gateway-404"]


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/auth/me",
        "/api/v1/admin/users",
        "/api/v1/notifications",
        "/api/v1/audit",
        "/api/v1/seat/rooms",
        "/api/v1/room/applications/mine",
        "/api/v1/repair/orders/mine",
    ],
)
def test_public_routes_reach_service_auth(http, path):
    # 无凭证时由后端返回 401，错误体里的请求 ID 能证明网关把它传给了服务。
    request_id = "a" * 64
    response = http.get(path, headers={"X-Request-ID": request_id})
    assert response.status_code == 401
    body = response.json()
    assert body["code"] == "UNAUTHENTICATED"
    assert body["request_id"] == request_id
    assert response.headers.get_list("X-Request-ID") == [request_id]


@pytest.mark.parametrize("invalid", ["bad_id", "a" * 65])
def test_gateway_replaces_invalid_request_id(http, invalid):
    response = http.get("/api/v1/auth/me", headers={"X-Request-ID": invalid})
    assert response.status_code == 401
    request_id = response.json()["request_id"]
    assert re.fullmatch(r"[A-Za-z0-9-]{1,64}", request_id)
    assert response.headers.get_list("X-Request-ID") == [request_id]


@pytest.mark.parametrize(
    ("route", "service"),
    [("common", "common"), ("m1", "m1-seat"), ("m2", "m2-room"), ("m3", "m3-repair")],
)
def test_gateway_routes_to_expected_service(http, route, service):
    # 四个服务的版本号通常相同，检查服务名才能发现路由串到其他服务。
    response = http.get(f"/ops/{route}/version")
    assert response.status_code == 200
    assert response.json()["service"] == service


def test_frontend_route_serves_page(http):
    response = http.get("/seat/search")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert 'id="app"' in response.text
