"""A minimal client for Firefox's Marionette protocol, so the tests need only Python and Firefox."""
import json
import os
import pathlib
import shutil
import socket
import subprocess
import tempfile
import time


class Firefox:
    def __init__(self, binary="firefox", headless=True, prefs=None, profile=None):
        self.tmp = tempfile.mkdtemp(prefix="searcher-test-")
        self.profile = pathlib.Path(profile or self.tmp)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        all_prefs = {
            "marionette.port": port,
            "browser.shell.checkDefaultBrowser": False,
            "browser.startup.homepage_override.mstone": "ignore",
            "datareporting.policy.dataSubmissionEnabled": False,
            "app.update.enabled": False,
            # Ignore a copy of the extension installed in Firefox's own folder.
            "extensions.sideloadScopes": 1,
            "browser.aboutwelcome.enabled": False,
            "toolkit.cosmeticAnimations.enabled": False,
            **(prefs or {}),
        }
        (self.profile / "user.js").write_text(
            "".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in all_prefs.items())
        )
        self.log = open(self.profile / "test.log", "w")
        args = [binary, "--marionette", "--no-remote",
                "--profile", str(self.profile), "about:blank"]
        if headless:
            args.insert(1, "--headless")
        self.process = subprocess.Popen(args, stdout=self.log, stderr=self.log,
                                        env={**os.environ, "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1"})
        for _ in range(200):
            try:
                self.sock = socket.create_connection(("127.0.0.1", port), timeout=30)
                break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("Firefox didn't start")
        self.buffer = b""
        self.id = 0
        self._read()
        self("WebDriver:NewSession", {"capabilities": {"alwaysMatch": {"acceptInsecureCerts": True}}})

    def _read(self):
        while b":" not in self.buffer:
            self._fill()
        size, rest = self.buffer.split(b":", 1)
        self.buffer = rest
        while len(self.buffer) < int(size):
            self._fill()
        message, self.buffer = self.buffer[:int(size)], self.buffer[int(size):]
        return json.loads(message)

    def _fill(self):
        data = self.sock.recv(65536)
        if not data:
            raise RuntimeError("Firefox closed the connection")
        self.buffer += data

    def __call__(self, command, params=None):
        self.id += 1
        data = json.dumps([0, self.id, command, params or {}]).encode()
        self.sock.sendall(str(len(data)).encode() + b":" + data)
        _, _, error, result = self._read()
        if error:
            raise RuntimeError(f"{command}: {error['error']}: {error['message']}")
        return result.get("value") if isinstance(result, dict) and "value" in result else result

    def context(self, name):
        self("Marionette:SetContext", {"value": name})

    def js(self, script, *args):
        return self("WebDriver:ExecuteAsyncScript", {
            "script": "const done = arguments[arguments.length - 1];"
                      "(async (...args) => {" + script + "})(...arguments)"
                      ".then(done, (e) => done({ jsError: String(e) }));",
            "args": list(args), "timeout": 15000,
        })

    def chrome(self, script, *args):
        """Runs script with the browser's own privileges."""
        self.context("chrome")
        try:
            return self.js(script, *args)
        finally:
            self.context("content")

    def go(self, url):
        self("WebDriver:Navigate", {"url": url})

    def keys(self, *keys):
        """Presses keys one by one. A key is a character, or held ones plus it: ("ctrl", " ")."""
        special = {"enter": "", "esc": "", "down": "", "up": "",
                   "tab": "", "backspace": "", "delete": "",
                   "ctrl": "", "shift": "", "alt": ""}
        actions = []
        for key in keys:
            parts = [special.get(p, p) for p in (key if isinstance(key, tuple) else (key,))]
            actions += [{"type": "keyDown", "value": p} for p in parts]
            actions += [{"type": "keyUp", "value": p} for p in reversed(parts)]
        self("WebDriver:PerformActions",
             {"actions": [{"type": "key", "id": "k", "actions": actions}]})

    def screenshot(self, path):
        import base64
        data = self("WebDriver:TakeScreenshot", {"full": False, "scroll": False})
        pathlib.Path(path).write_bytes(base64.b64decode(data))

    def quit(self):
        try:
            self("Marionette:Quit", {"flags": ["eAttemptQuit"]})
        except Exception:
            pass
        try:
            self.process.wait(10)
        except subprocess.TimeoutExpired:
            self.process.kill()
        self.log.close()
        shutil.rmtree(self.tmp, ignore_errors=True)
