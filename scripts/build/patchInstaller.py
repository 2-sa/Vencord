import os
import re
import sys
from pathlib import Path

FORBIDDEN_UPSTREAM_HOSTS = (
    "github.com/Vendicated/Vencord",
    "api.github.com/repos/Vendicated/Vencord",
    "github.com/Vencord/Installer",
    "api.github.com/repos/Vencord/Installer",
    "vencord.dev",
)


def require_file(installer_path: Path, *candidates: str) -> Path:
    for rel in candidates:
        candidate = installer_path / rel
        if candidate.exists():
            return candidate
    raise RuntimeError(f"Could not find expected installer file (tried: {', '.join(candidates)}) under {installer_path}")


def replace_required(text: str, old: str, new: str, path: Path) -> str:
    if old not in text:
        raise RuntimeError(f"Could not patch {path}: expected snippet not found: {old!r}")
    return text.replace(old, new)


def replace_regex_required(text: str, pattern: str, repl: str, path: Path) -> str:
    new_text, count = re.subn(pattern, repl, text)
    if count == 0:
        raise RuntimeError(f"Could not patch {path}: expected pattern not found: {pattern!r}")
    return new_text


def assert_no_upstream_links(text: str, path: Path) -> None:
    for host in FORBIDDEN_UPSTREAM_HOSTS:
        if host in text:
            raise RuntimeError(f"Upstream link {host!r} still present in {path}")


def patch_constants(installer_path: Path, repo: str, release_api: str) -> None:
    constants_file = require_file(installer_path, "installer/constants.go", "constants.go")

    repo_url = f"https://github.com/{repo}"
    c_text = constants_file.read_text(encoding="utf-8")
    c_text = replace_regex_required(
        c_text,
        r'const [Rr]eleaseUrl = "https://api\.github\.com/repos/Vendicated/Vencord/releases/latest"',
        f'const releaseUrl = "{release_api}"',
        constants_file,
    )
    c_text = replace_regex_required(
        c_text,
        r'const [Rr]eleaseUrlFallback = "https://vencord\.dev/releases/vencord"',
        f'const releaseUrlFallback = "{release_api}"',
        constants_file,
    )
    c_text = replace_regex_required(
        c_text,
        r'const [Ii]nstallerReleaseUrl = "https://api\.github\.com/repos/Vencord/Installer/releases/latest"',
        f'const installerReleaseUrl = "{release_api}"',
        constants_file,
    )
    c_text = replace_regex_required(
        c_text,
        r'const [Ii]nstallerReleaseUrlFallback = "https://vencord\.dev/releases/installer"',
        f'const installerReleaseUrlFallback = "{release_api}"',
        constants_file,
    )
    c_text = replace_regex_required(
        c_text,
        r'var [Uu]serAgent = "VencordInstaller/" \+ buildinfo\.InstallerGitHash \+ " \(https://github\.com/Vencord/Installer\)"',
        f'var userAgent = "VencordInstaller/" + buildinfo.InstallerGitHash + " ({repo_url})"',
        constants_file,
    )
    assert_no_upstream_links(c_text, constants_file)
    constants_file.write_text(c_text, encoding="utf-8")
    print(f"Patched {constants_file} -> {release_api}")


def patch_self_updater(installer_path: Path, repo: str) -> None:
    updater_file = require_file(installer_path, "installer/self_updater.go", "self_updater.go")

    u_text = updater_file.read_text(encoding="utf-8")
    u_text = replace_required(
        u_text,
        'const BaseUrl = "https://github.com/Vencord/Installer/releases/latest/download/"',
        f'const BaseUrl = "https://github.com/{repo}/releases/latest/download/"',
        updater_file,
    )
    u_text = replace_required(
        u_text,
        'return BaseUrl + "VencordInstaller.dmg"',
        'return BaseUrl + "ArabicUI-Vencord-macOS-Universal.dmg"',
        updater_file,
    )
    assert_no_upstream_links(u_text, updater_file)
    updater_file.write_text(u_text, encoding="utf-8")
    print(f"Patched {updater_file} -> {repo}")


def patch_gui(installer_path: Path, repo: str, site_url: str, site_host: str) -> None:
    gui_file = require_file(installer_path, "gui/gui.go", "gui.go")

    repo_url = f"https://github.com/{repo}"
    support_url = f"{site_url}/#faq"
    g_text = gui_file.read_text(encoding="utf-8")
    g_text = replace_required(
        g_text,
        '"https://github.com/Vendicated/Vencord"',
        f'"{repo_url}"',
        gui_file,
    )
    g_text = replace_required(
        g_text,
        '"https://github.com/Vencord/Installer"',
        f'"{repo_url}"',
        gui_file,
    )
    g_text = replace_required(
        g_text,
        '"https://vencord.dev/support"',
        f'"{support_url}"',
        gui_file,
    )
    g_text = replace_required(
        g_text,
        'ui.Text("Only download Vencord from GitHub or vencord.dev. Other sites are malicious.")',
        f'ui.Text("Only download ArabicUI Vencord from GitHub ({repo}) or {site_host}. Other sites are malicious.")',
        gui_file,
    )
    g_text = replace_required(
        g_text,
        'urlLink("vencord.dev", "https://vencord.dev")',
        f'urlLink("{site_host}", "{site_url}")',
        gui_file,
    )
    assert_no_upstream_links(g_text, gui_file)
    gui_file.write_text(g_text, encoding="utf-8")
    print(f"Patched {gui_file} -> {repo_url} & {site_url}")


def patch_cli(installer_path: Path, site_url: str) -> None:
    cli_file = require_file(installer_path, "cli/cli.go", "cli.go")

    c_text = cli_file.read_text(encoding="utf-8")
    c_text = replace_required(c_text, "https://vencord.dev/support", f"{site_url}/#faq", cli_file)
    assert_no_upstream_links(c_text, cli_file)
    cli_file.write_text(c_text, encoding="utf-8")
    print(f"Patched {cli_file} -> {site_url}/#faq")


def patch_patcher(installer_path: Path) -> None:
    patcher_file = require_file(installer_path, "installer/patcher.go", "patcher.go")

    p_text = patcher_file.read_text(encoding="utf-8")
    if "os.UserConfigDir()" in p_text:
        print(f"Verified {patcher_file} already uses os.UserConfigDir()")
        return

    pattern = r'configDir := os\.Getenv\("XDG_CONFIG_HOME"\)\s*if configDir == "" \{\s*configDir = filepath\.Join\(os\.Getenv\("HOME"\), "\.config"\)\s*\}'
    replacement = '''configDir, err := os.UserConfigDir()
\t\tif err != nil || configDir == "" {
\t\t\tconfigDir = os.Getenv("XDG_CONFIG_HOME")
\t\t\tif configDir == "" {
\t\t\t\tconfigDir = filepath.Join(os.Getenv("HOME"), ".config")
\t\t\t}
\t\t}'''
    new_p_text = re.sub(pattern, replacement, p_text)
    if new_p_text == p_text:
        raise RuntimeError(f"Could not patch {patcher_file}: pattern not found")
    patcher_file.write_text(new_p_text, encoding="utf-8")
    print(f"Patched {patcher_file} with os.UserConfigDir() fix")


def patch_installer(installer_path: Path) -> None:
    repo = os.environ.get("GITHUB_REPOSITORY", "2-sa/Vencord")
    release_api = os.environ.get("RELEASE_API", f"https://api.github.com/repos/{repo}/releases/latest")
    site_url = os.environ.get("ARABICUI_SITE_URL", "https://vencord-2-sa.vercel.app").rstrip("/")
    site_host = site_url.removeprefix("https://").removeprefix("http://").split("/")[0]

    patch_constants(installer_path, repo, release_api)
    patch_self_updater(installer_path, repo)
    patch_gui(installer_path, repo, site_url, site_host)
    patch_cli(installer_path, site_url)
    patch_patcher(installer_path)


if __name__ == "__main__":
    target = Path(sys.argv[1] if len(sys.argv) > 1 else "installer")
    patch_installer(target)
