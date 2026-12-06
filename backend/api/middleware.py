"""
Noor Al-Quran — Custom Security Middleware
Applies CSP, strict security headers, cache-control on sensitive endpoints,
and protection against framing and content-type sniffing.
"""

from django.utils.cache import patch_vary_headers


class SecurityHeadersMiddleware:
    """
    Middleware that adds Content Security Policy (CSP), Referrer-Policy,
    Permissions-Policy, and no-store protections to outgoing responses.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)

        # Strict Content Security Policy (zero inline allowances on frontend/API routes)
        if request.path.startswith("/api/"):
            response["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
        elif request.path.startswith("/admin/"):
            response["Content-Security-Policy"] = (
                "default-src 'self'; script-src 'self' 'unsafe-inline'; "
                "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                "frame-ancestors 'none'; base-uri 'self'"
            )
        else:
            csp_policies = [
                "default-src 'self'",
                "script-src 'self'",
                "script-src-attr 'none'",
                "style-src 'self' https://fonts.googleapis.com",
                "style-src-attr 'none'",
                "font-src 'self' https://fonts.gstatic.com data:",
                "img-src 'self' data: https: blob:",
                "media-src 'self' https: blob: data:",
                "connect-src 'self' https://api.alquran.cloud https://api.aladhan.com "
                "https://cdn.islamic.network https://everyayah.com https://*.mp3quran.net "
                "https://download.quranplayermp3.com https://archive.org https://*.archive.org "
                "https://media.way2quran.com https://verses.quran.foundation https://cdn.jsdelivr.net "
                "https://fonts.googleapis.com https://fonts.gstatic.com "
                "https://ipapi.co https://get.geojs.io "
                "https://nur-quran.onrender.com https://*.netlify.app",
                "object-src 'none'",
                "frame-ancestors 'none'",
                "base-uri 'self'",
                "form-action 'self'",
            ]
            response["Content-Security-Policy"] = "; ".join(csp_policies)

        if request.path.startswith(("/api/auth/", "/api/bookmarks/", "/api/notifications/")):
            response["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
            response["Pragma"] = "no-cache"
            patch_vary_headers(response, ("Authorization", "Cookie"))

        # Additional protection headers
        response["X-Content-Type-Options"] = "nosniff"
        response["X-Frame-Options"] = "DENY"
        response["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response["Permissions-Policy"] = "geolocation=(self), microphone=(), camera=()"
        response["X-Permitted-Cross-Domain-Policies"] = "none"
        response["Cross-Origin-Opener-Policy"] = "same-origin"

        return response
