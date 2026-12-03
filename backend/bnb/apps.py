from django.apps import AppConfig


class BnbConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "bnb"
    verbose_name = "BnB management"

    def ready(self):
        from . import sheetsync  # noqa: F401 — registers the sheet-sync change watchers
