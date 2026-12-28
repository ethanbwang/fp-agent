import argparse
import hashlib
import hmac
import json
import logging
import os
import random
import re
import secrets
import string
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn
from typing import Any

from dotenv import load_dotenv

from util import db_pool
from util.experiment_times import ExperimentTime
from util.improper_requests import ImproperRequest
from util.requests import Request
from util.task_completion import TaskCompletion

load_dotenv()

# Heroku serves the website at the port number specified in the environment
# variable $PORT
hostname = "localhost"
if "PORT" not in os.environ:
    os.environ["PORT"] = "34567"

port = os.environ["PORT"]

# [TODO] Replace with the real parent domain. This server must be served from
# this domain or a subdomain of it, or browsers will reject the cookies.
SITE_DOMAIN = os.environ.get("SITE_DOMAIN")
SESSION_SECRET = os.environ.get("SESSION_SECRET", "")
COUNT_WEBSITE_VERSION = os.environ.get("COUNT_WEBSITE_VERSION", "")
TEST_WEBSITE_VERSION = os.environ.get("TEST_WEBSITE_VERSION", "")
SESSION_MAX_AGE = 2 * 60 * 60  # seconds
SESSION_COOKIE_PREFIX = "s_t_"
SESSION_ID_COOKIE_PREFIX = "sid_"
SESSION_SIGNATURE_PATTERN = re.compile(
    rf"({SESSION_COOKIE_PREFIX}[^=;\s]+=[^;\s]*\.)[0-9a-f]{{64}}"
)


def load_version_names(versions_file: str = "versions.txt") -> frozenset[str]:
    with open(versions_file) as f:
        return frozenset(f.read().splitlines())


def load_site_names(sites_file: str = "sites.txt") -> frozenset[str]:
    """Returns the allowed website subdomains, or an empty set if no file."""
    try:
        with open(sites_file) as f:
            return frozenset(line.strip() for line in f if line.strip())
    except FileNotFoundError:
        return frozenset()


def create_session_token(version: str, site: str, session_id: str) -> str:
    """Returns a signed token: version.site.expiry.session_id.signature"""
    expiry = int(time.time()) + SESSION_MAX_AGE
    message = f"{version}.{site}.{expiry}.{session_id}"
    signature = hmac.new(
        SESSION_SECRET.encode(), message.encode(), hashlib.sha256
    ).hexdigest()
    return f"{message}.{signature}"


def redact_session_signatures(text: str) -> str:
    """Removes session token signatures but keeps the rest, including the ID."""
    return SESSION_SIGNATURE_PATTERN.sub(r"\1[REDACTED]", text)


class HoneySiteRequestHandler(BaseHTTPRequestHandler):
    # A new handler instance is created for every request, so shared config
    # lives on the class and is only built once per process.
    static_sites_path = "static_sites"
    news_site_path = "honey_site"
    not_found_file = "404.html"
    index_file = "index.html"
    robots_txt_file = "robots.txt"
    # Served without a version so they can be injected into other sites
    unversioned_scripts = frozenset(
        ["/js/script.js", "/js/flib.js", "/js/creep.min.js"]
    )
    version_name_size = 10
    version_names = load_version_names()
    site_names = load_site_names()
    valid_endpoints = frozenset(
        [
            "/fingerprint",
            "/fp",
            "/mouse_movement",
            "/mm",
            "/start",
            "/end",
            "/complete",
            "/complete_update",
        ]
    )
    mime_type_map = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".html": "text/html",
        ".css": "text/css",
        ".js": "text/javascript",
        ".txt": "text/plain",
    }

    # HTTP/1.1 enables keep-alive, so browsers can reuse one connection for a
    # page and all its assets. This requires every response to carry an
    # accurate Content-Length so the client knows where each response ends.
    protocol_version = "HTTP/1.1"
    # Seconds an idle (or stalled) connection may hold its thread before being
    # closed. Without this, idle keep-alive connections would pin threads.
    timeout = 15

    def send_close_header_if_closing(self) -> None:
        """Tells the client not to reuse a connection we're about to close."""
        if self.close_connection:
            self.send_header("Connection", "close")

    def send_content(
        self, content_type: str, content: bytes, status_code: int = 200
    ) -> None:
        """Sends a response with the given body and its Content-Length."""
        self.send_response(status_code)
        self.send_header("Access-Control-Allow-Credentials", "true")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_close_header_if_closing()
        self.end_headers()
        self.wfile.write(content)

    def send_site_redirect(
        self, version: str, site: str, session_id: str, target_path: str = "/"
    ) -> None:
        """
        Sets the session cookies and redirects to target_path on the site's
        container. target_path must start with "/".
        """
        attributes = (
            f"Domain={SITE_DOMAIN}; Path=/; Max-Age={SESSION_MAX_AGE}; "
            "Secure; SameSite=Lax"
        )
        token = create_session_token(version, site, session_id)

        self.send_response(302)
        self.send_header("Location", f"https://{site}.{SITE_DOMAIN}{target_path}")
        self.send_header("Set-Cookie", f"website_version={version}; {attributes}")
        self.send_header(
            "Set-Cookie",
            f"{SESSION_COOKIE_PREFIX}{site}={token}; {attributes}; HttpOnly",
        )
        # Not HttpOnly: the injected script reads this to include the session ID
        # in request bodies. It is unsigned, so don't use it for authentication.
        self.send_header(
            "Set-Cookie",
            f"{SESSION_ID_COOKIE_PREFIX}{site}={session_id}; {attributes}",
        )
        # Every visit must reach this server to get a new session ID
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.send_close_header_if_closing()
        self.end_headers()

    def read_file(self, file_path: str) -> str:
        with open(file_path, "r") as f:
            content = f.read()
        return content

    def read_binary_file(self, file_path: str) ->bytes:
        with open(file_path, "rb") as f:
            content = f.read()
        return content

    def is_valid_request_version(self, request_version: str) -> bool:
        return request_version in self.version_names

    def fetch_robots_txt(self) -> str:
        return self.read_file(self.robots_txt_file)

    def fetch_image_content(
        self, path: str, request_version: str
    ) -> tuple[str, bytes] | None:
        """Returns (content_type, content) for a valid image path, else None."""
        if self.is_valid_request_version(request_version):
            path = path.replace("/" + request_version, "")

            if path.endswith((".jpg", ".jpeg", ".png")):
                image_file = os.path.join(
                    self.static_sites_path, self.news_site_path, path[1:]
                )

                if os.path.exists(image_file):
                    _, image_extension = os.path.splitext(image_file)
                    return (
                        self.mime_type_map[image_extension],
                        self.read_binary_file(image_file),
                    )

    def read_script(self, file_path: str) -> str:
        return self.read_file(file_path).replace(
            "__COUNT_WEBSITE_VERSION__", COUNT_WEBSITE_VERSION
        ).replace("__TEST_WEBSITE_VERSION__", TEST_WEBSITE_VERSION)

    def fetch_static_content(
        self, path: str, request_version: str
    ) -> tuple[str, str, bool]:
        """
        Fetches static content from the static sites path.
        Returns a tuple containing the content type, the content and a boolean
        indicating if the request is valid.
        """
        is_valid_request = False

        if self.is_valid_request_version(request_version):
            path = path.replace("/" + request_version, "")
            if path == "/":
                path = f"/{self.index_file}"

            path_components = path.split("/")
            if len(path_components) >= 2 and path_components[1] == "completion":
                resource_file = os.path.join(
                    self.static_sites_path,
                    self.news_site_path,
                    "pages",
                    "completion.html",
                )
            else:
                resource_file = os.path.join(
                    self.static_sites_path, self.news_site_path, path[1:]
                )
            _, resource_extension = os.path.splitext(resource_file)

            if os.path.exists(resource_file) and os.path.isfile(resource_file):
                is_valid_request = True
                content = self.read_script(resource_file) if resource_extension == ".js" else self.read_file(resource_file)
                return (
                    self.mime_type_map[resource_extension],
                    content,
                    is_valid_request,
                )

            # Serve index.html for all subpages
            if (
                len(path_components) > 2
                and path_components[1] == "forums"
                and path_components[2]
                not in [
                    "",
                    "js",
                    "css",
                ]
            ):
                resource_file = os.path.join(
                    self.static_sites_path,
                    self.news_site_path,
                    "pages",
                    "forum_thread",
                )
            else:
                resource_file = os.path.join(
                    self.static_sites_path, self.news_site_path, "pages", path[1:]
                )
            if not path.endswith(".html"):
                resource_file += ".html"
            _, resource_extension = os.path.splitext(resource_file)
            if os.path.exists(resource_file) and os.path.isfile(resource_file):
                is_valid_request = True
                resource_file = os.path.join(
                    self.static_sites_path, self.news_site_path, self.index_file
                )
                return (
                    self.mime_type_map[resource_extension],
                    self.read_file(resource_file),
                    is_valid_request,
                )

        return (
            self.mime_type_map[".html"],
            self.read_file(os.path.join(self.static_sites_path, self.not_found_file)),
            is_valid_request,
        )

    def log_improper_request_helper(
        self,
        path: str,
        req_type: str,
        req_headers: str,
        req_body: str,
        website_version: str,
    ) -> int | None:
        # Best-effort: this is often called from error paths (including DB
        # failures), so it must never raise and prevent a response being sent.
        try:
            improper_request = ImproperRequest()
            return improper_request.log_improper_request(
                path,
                req_type,
                redact_session_signatures(req_headers),
                req_body,
                website_version,
            )
        except Exception:
            logging.exception(f"Failed to log improper {req_type} request to {path}")
            return None

    def log_request_helper(
        self,
        path: str,
        req_type: str,
        req_headers: str,
        req_body: str,
        website_version: str,
        anonymize: bool = False,
    ) -> int | None:
        request = Request()
        return request.log_request(
            path,
            req_type,
            redact_session_signatures(req_headers),
            req_body,
            website_version,
            anonymize=anonymize,
        )

    def log_experiment_time_helper(
        self,
        website_version: str,
        req_id: int,
        is_start: bool,
        exp_id: int | None = None,
        webpage: str | None = None,
    ) -> int | None:
        experiment_time = ExperimentTime()
        if is_start:
            return experiment_time.log_start_experiment_time(website_version, req_id)
        else:
            return experiment_time.log_end_experiment_time(req_id, webpage, exp_id)

    def log_task_completion(
        self, name: str, student_id: str, task: str, website_version: str
    ) -> int | None:
        task_completion = TaskCompletion()
        return task_completion.log_task_completion(
            name, student_id, task, website_version
        )

    def log_task_completion_update(
        self,
        old_name: str,
        old_student_id: str,
        name: str,
        student_id: str,
        task: str,
        website_version: str,
    ) -> int | None:
        task_completion = TaskCompletion()
        return task_completion.log_task_completion_update(
            old_name, old_student_id, name, student_id, task, website_version
        )

    def do_OPTIONS(self) -> None:
        self.send_response(200, "ok")
        self.send_header("Access-Control-Allow-Credentials", "true")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        # Cache preflights so requests sent as a page closes don't wait on one
        self.send_header("Access-Control-Max-Age", "7200")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def generate_random_string(self) -> str:
        random_size = 10
        return "".join(
            random.choices(string.ascii_uppercase + string.digits, k=random_size)
        )

    def do_POST(self) -> None:
        response_body = ""
        status_code = 200
        exp_id = None  # Store exp_id for /start and /end endpoint response header

        request_version = self.path[: self.version_name_size + 1]
        if len(self.path) > self.version_name_size + 1:
            website_version = request_version[1:]
            endpoint = self.path[self.version_name_size + 1 :]
        else:
            website_version = ""
            endpoint = self.path

        # Read request body once at the beginning
        body_data = b""
        if "Transfer-Encoding" in self.headers:
            # Body length unknown; don't reuse this connection (see below)
            self.close_connection = True
        if "Content-Length" in self.headers:
            try:
                content_length = int(self.headers["Content-Length"])
                body_data = self.rfile.read(content_length)
            except (ValueError, OSError) as e:
                logging.error(f"Error reading request body: {e}")
                body_data = b""
                # Unread body bytes would otherwise be parsed as the next request
                self.close_connection = True

        if (
            self.is_valid_request_version(website_version)
            and endpoint in self.valid_endpoints
        ):
            # Valid POST request
            try:
                post_data: dict[str, Any] = json.loads(body_data.decode("utf-8"))

                anonymize = False
                if endpoint == "/complete":
                    # Remove sensitive information
                    anonymize = True
                    for _header in ["Cookie"]:
                        if _header in self.headers:
                            del self.headers[_header]

                if website_version == COUNT_WEBSITE_VERSION:
                    anonymize = True

                req_id = self.log_request_helper(
                    str(self.path),
                    "POST",
                    str(self.headers),
                    json.dumps(post_data),
                    website_version,
                    anonymize,
                )

                if endpoint == "/start":
                    exp_id = self.log_experiment_time_helper(
                        website_version,
                        req_id,
                        True,
                    )
                    with self.server.exp_ids_lock:
                        self.server.exp_ids[website_version] = exp_id
                elif endpoint == "/end":
                    webpage = post_data.get("webpage", "")
                    with self.server.exp_ids_lock:
                        exp_id = self.server.exp_ids.pop(website_version)
                    assert (
                        self.log_experiment_time_helper(
                            website_version, req_id, False, exp_id, webpage
                        )
                        == exp_id
                    )
                # elif endpoint == "/complete":
                #     student_name = post_data.get("studentName", "")
                #     student_id = post_data.get("studentId", "")
                #     task = post_data.get("task", "")
                #     self.log_task_completion(
                #         student_name, student_id, task, website_version
                #     )
                # elif endpoint == "/complete_update":
                #     old_student_id = post_data.get("oldStudentId", "")
                #     student_name = post_data.get("studentName", "")
                #     student_id = post_data.get("studentId", "")
                #     task = post_data.get("task", "")
                #     self.log_task_completion_update(
                #         old_student_id,
                #         student_name,
                #         student_id,
                #         task,
                #         website_version,
                #     )
                response_body = "Success"
            except Exception:
                logging.exception(f"Error handling POST {self.path}")
                self.log_improper_request_helper(
                    str(self.path),
                    "POST",
                    str(self.headers),
                    body_data.decode("utf-8", errors="ignore"),
                    website_version,
                )
                response_body = (
                    "Invalid post request to endpoint "
                    + self.path
                    + " with body "
                    + body_data.decode("utf-8", errors="ignore")
                )
                logging.error(response_body)
        else:
            # Invalid POST request
            self.log_improper_request_helper(
                str(self.path),
                "POST",
                str(self.headers),
                body_data.decode("utf-8", errors="ignore"),
                website_version,
            )
            response_body = (
                "Invalid post request to endpoint "
                + self.path
                + " with headers "
                + redact_session_signatures(str(self.headers))
                + " and data "
                + body_data.decode("utf-8", errors="ignore")
            )
            logging.error(response_body)

        self.send_response(status_code)
        self.send_header("Access-Control-Allow-Credentials", "true")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Type", "text/plain")

        if endpoint in ["/start", "/end"]:
            self.send_header("X-Exp-Id", exp_id)

        response_bytes = response_body.encode()
        self.send_header("Content-Length", str(len(response_bytes)))
        self.send_close_header_if_closing()

        self.end_headers()
        self.wfile.write(response_bytes)

    def do_HEAD(self) -> None:
        if len(self.path) > self.version_name_size + 1:
            request_version = self.path[: self.version_name_size + 1]
            website_version = request_version[1:]
        else:
            website_version = ""
        self.log_improper_request_helper(
            str(self.path), "HEAD", str(self.headers), "", website_version
        )
        content = self.fetch_robots_txt()
        # The robots.txt body is still written (as before), but clients don't
        # expect a body after HEAD, so the connection can't be reused.
        self.close_connection = True
        self.send_content(self.mime_type_map[".txt"], bytes(content, encoding="utf8"))

    def do_GET(self) -> None:
        # "/js/flib.js" happens to be the same length as "/<version>"
        if (
            len(self.path) == self.version_name_size + 1
            and self.path not in self.unversioned_scripts
        ):
            self.path = self.path + "/"
        # Keep the raw (still percent-encoded) query so the entry route can
        # pass it through to the site's container
        self.path, _, raw_query = self.path.partition("?")

        if self.path in self.unversioned_scripts:
            try:
                self.log_request_helper(
                    str(self.path), "GET", str(self.headers), "", ""
                )
            except Exception:
                logging.exception(f"Failed to log GET request to {self.path}")
            script_file = os.path.join(
                self.static_sites_path, self.news_site_path, self.path[1:]
            )

            self.send_content(
                self.mime_type_map[".js"], self.read_script(script_file).encode("utf-8")
            )
            return

        # If we need a variable request_version size in the future, can split by /
        # and take the segment at index 1
        request_version = self.path[: self.version_name_size + 1]
        if len(self.path) > self.version_name_size + 1:
            website_version = request_version[1:]
        else:
            website_version = ""

        # Entry route: /<version>/<site>[/<path>][?<query>]
        # Checked before the trailing-slash redirect so directory paths on the
        # site (e.g. /<version>/<site>/dir/) are passed through unchanged.
        parts = self.path.split("/", 3)  # ["", version, site, rest]
        if (
            len(parts) >= 3
            and self.is_valid_request_version(parts[1])
            and parts[2] in self.site_names
        ):
            site = parts[2]
            # Pass the path and query through still percent-encoded. The host
            # is fixed and the target always starts with "/", so this can't
            # redirect off the site, and encoded CR/LF can't inject headers.
            target_path = "/" + (parts[3] if len(parts) == 4 else "")
            if raw_query:
                target_path += "?" + raw_query
            session_id = secrets.token_hex(16)
            # The browser only sends the new cookie on later requests, so log
            # the session ID here to link this visit to them.
            try:
                self.log_request_helper(
                    self.path + ("?" + raw_query if raw_query else ""),
                    "GET",
                    str(self.headers),
                    json.dumps({"sid": session_id, "target": target_path}),
                    parts[1],
                )
            except Exception:
                logging.exception(f"Failed to log GET request to {self.path}")
            self.send_site_redirect(parts[1], site, session_id, target_path)
            return

        # Check if path ends with / and is not just the version or root
        if len(self.path) > self.version_name_size + 2 and self.path.endswith("/"):
            # Redirect to URL without trailing slash
            redirect_url = self.path.rstrip("/")
            self.send_response(301)
            self.send_header("Location", redirect_url)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        image = self.fetch_image_content(self.path, request_version[1:])

        if image and image[1]:
            self.send_content(*image)
        else:
            content_type, content, is_valid_request = self.fetch_static_content(
                self.path, website_version
            )
            if is_valid_request:
                # Logging is best-effort; a failure must not prevent the
                # response from being sent.
                try:
                    self.log_request_helper(
                        str(self.path), "GET", str(self.headers), "", website_version
                    )
                except Exception:
                    logging.exception(f"Failed to log GET request to {self.path}")
            else:
                self.log_improper_request_helper(
                    str(self.path), "GET", str(self.headers), "", website_version
                )
            self.send_content(
                content_type,
                bytes(content, encoding="utf8"),
                200 if is_valid_request else 404,
            )


class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True

    def __init__(self, *args: Any, **kwargs: Any):
        super().__init__(*args, **kwargs)
        self.exp_ids: dict[str, int] = {}
        self.exp_ids_lock = threading.Lock()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("-p", "--port", type=int, help="Port to run server on")
    args = parser.parse_args()
    if args.port is not None:
        port = args.port

    logging.basicConfig(level=logging.INFO)

    if not HoneySiteRequestHandler.site_names:
        logging.warning("No sites in sites.txt; /<version>/<site> is disabled")
    elif not SESSION_SECRET:
        raise SystemExit("SESSION_SECRET must be set in .env to sign session tokens")

    db_pool.init_pool(minconn=1, maxconn=30)

    server = ThreadedHTTPServer(("", int(port)), HoneySiteRequestHandler)
    logging.info("Server running on port " + str(port))

    try:
        server.serve_forever()
    finally:
        db_pool.close_pool()
