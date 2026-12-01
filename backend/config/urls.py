import posixpath

from django.conf import settings
from django.contrib import admin
from django.contrib.staticfiles.views import serve as serve_static
from django.http import FileResponse, Http404, HttpResponse
from django.urls import include, path, re_path
from django.views.static import serve as serve_media

admin.site.site_header = "BnB Management Admin"
admin.site.site_title = "BnB Management"

# Production: the React build lives in <app root>/public/ (a symlink to
# frontend/dist, with static -> staticfiles and media -> media inside it).
# Some hosts pass every request to Passenger instead of serving docroot
# files from Apache, so serve real files here too and fall back to
# index.html so React Router can take over.
DOCROOT = settings.BASE_DIR.parent / "public"
INDEX_HTML = DOCROOT / "index.html"


def spa(request):
    rel = posixpath.normpath(request.path.lstrip("/"))
    if rel != "." and not rel.startswith(".."):
        candidate = DOCROOT / rel
        if candidate.is_file():
            response = FileResponse(candidate.open("rb"))
            # Vite content-hashes asset filenames, so they're safe to cache forever.
            if rel.startswith("assets/"):
                response["Cache-Control"] = "public, max-age=31536000, immutable"
            return response
        # A real file request that misses (e.g. a stale index.html asking for
        # last deploy's hashed assets) must 404 — answering with index.html
        # makes browsers fail with confusing MIME-type errors.
        if rel.startswith("assets/") or "." in posixpath.basename(rel):
            raise Http404
    if INDEX_HTML.is_file():
        # index.html points at hashed assets — always revalidate so browsers
        # pick up new deploys instead of running a stale cached shell.
        response = HttpResponse(INDEX_HTML.read_text(encoding="utf-8"), content_type="text/html")
        response["Cache-Control"] = "no-cache"
        return response
    raise Http404


urlpatterns = [
    # Django admin lives at /site-admin/ — /admin/... belongs to the React
    # app's admin workspace (role slug "admin"), and giving both the same
    # prefix sent every SPA admin page straight to the Django login.
    path("site-admin/", admin.site.urls),
    path("api/auth/", include("accounts.urls")),
    path("api/hr/", include("hr.urls")),
    path("api/bnb/", include("bnb.urls")),
    # Serve static & media through Django as well as from the docroot —
    # hosts that never wire public/static -> staticfiles still get styled
    # admin pages, and the finders locate app assets even before
    # collectstatic has run. insecure=True lifts serve()'s DEBUG-only check.
    re_path(r"^static/(?P<path>.*)$", serve_static, {"insecure": True}),
    re_path(r"^media/(?P<path>.*)$", serve_media, {"document_root": settings.MEDIA_ROOT}),
    re_path(r"^(?!api/|site-admin/|static/|media/).*$", spa),
]
