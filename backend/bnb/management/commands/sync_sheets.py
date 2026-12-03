from django.core.management.base import BaseCommand

from bnb.models import BranchSettings
from bnb.sheetsync import flush_branch


class Command(BaseCommand):
    """Push branch registers to their Google Sheets — branches with unsynced
    changes by default, every configured branch with `--all`. Timed pushes
    already run inside the server; this is the catch-up for downtime and a
    manual flush (e.g. from Task Scheduler or cron)."""

    help = "Push branch data to configured Google Sheets."

    def add_arguments(self, parser):
        parser.add_argument(
            "--all", action="store_true",
            help="push every branch with sync configured, dirty or not",
        )

    def handle(self, *args, **options):
        qs = (
            BranchSettings.objects.filter(sheet_sync_enabled=True)
            .exclude(sheet_webapp_url="")
            .select_related("branch")
            .order_by("branch__name")
        )
        if not options["all"]:
            qs = qs.filter(sheet_dirty=True)
        if not qs.exists():
            self.stdout.write("Nothing to sync.")
            return
        for settings_obj in qs:
            ok = flush_branch(settings_obj.branch_id)
            settings_obj.refresh_from_db()
            if ok:
                self.stdout.write(self.style.SUCCESS(f"{settings_obj.branch.name}: pushed."))
            else:
                self.stdout.write(self.style.ERROR(
                    f"{settings_obj.branch.name}: failed — {settings_obj.sheet_last_error}"
                ))
