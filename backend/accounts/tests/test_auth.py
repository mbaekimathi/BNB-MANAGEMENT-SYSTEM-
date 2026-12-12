import io
import shutil
import tempfile

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django.urls import reverse
from PIL import Image
from rest_framework.test import APITestCase

from accounts.models import User
from bnb.models import Branch

MEDIA = tempfile.mkdtemp()
PASSWORD = "Sunrise-Suite-42"


def photo(name="me.png"):
    buf = io.BytesIO()
    Image.new("RGB", (40, 40), "orange").save(buf, "PNG")
    return SimpleUploadedFile(name, buf.getvalue(), content_type="image/png")


def signup_data(**overrides):
    data = {
        "first_name": "Amina",
        "last_name": "Otieno",
        "email": "Amina@Mail.test",
        "phone": "0712345678",
        "code": "482913",
        "password": PASSWORD,
        "confirm_password": PASSWORD,
        "photo": photo(),
    }
    data.update(overrides)
    return data


@override_settings(MEDIA_ROOT=MEDIA)
class AuthFlowTests(APITestCase):
    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(MEDIA, ignore_errors=True)

    def signup(self, **overrides):
        return self.client.post(reverse("auth-register"), signup_data(**overrides), format="multipart")

    def login(self, code="482913", password=PASSWORD):
        return self.client.post(reverse("auth-login"), {"code": code, "password": password}, format="json")

    def test_signup_creates_pending_branch_employee_with_photo(self):
        res = self.signup()
        self.assertEqual(res.status_code, 201, res.data)
        user = User.objects.get(code="482913")
        self.assertEqual(user.email, "amina@mail.test")
        self.assertEqual(user.status, User.Status.PENDING)
        self.assertEqual(user.role, User.Role.BRANCH_EMPLOYEE)
        self.assertTrue(user.photo.name.startswith("profile_photos/"))

    def test_signup_ignores_role_sent_by_client(self):
        self.signup(role="admin")
        self.assertEqual(User.objects.get(code="482913").role, User.Role.BRANCH_EMPLOYEE)

    def test_signup_validation(self):
        res = self.signup(code="12ab", confirm_password="other", phone="")
        self.assertEqual(res.status_code, 400)
        for field in ("code", "phone"):
            self.assertIn(field, res.data)

    def test_photo_is_optional(self):
        data = signup_data()
        del data["photo"]
        res = self.client.post(reverse("auth-register"), data, format="multipart")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertFalse(User.objects.get(code="482913").photo)
        self.assertIsNone(res.data["user"]["photo"])

    def test_numeric_password_allowed_even_same_as_code(self):
        res = self.signup(password="739104", confirm_password="739104")
        self.assertEqual(res.status_code, 201, res.data)
        User.objects.filter(code="482913").update(status=User.Status.ACTIVE)
        self.assertEqual(self.login(password="739104").status_code, 200)
        res = self.signup(code="555123", email="b@mail.test", password="555123", confirm_password="555123")
        self.assertEqual(res.status_code, 201, res.data)
        res = self.signup(code="777888", email="c@mail.test", password="12345678", confirm_password="12345678")
        self.assertEqual(res.status_code, 201, res.data)

    def test_short_non_pin_password_rejected(self):
        res = self.signup(password="abc123", confirm_password="abc123")
        self.assertEqual(res.status_code, 400)
        self.assertIn("password", res.data)

    def test_code_and_email_must_be_unique(self):
        self.signup()
        res = self.signup(email="amina@mail.test")
        self.assertIn("code", res.data)
        self.assertIn("email", res.data)

    def test_pending_employee_cannot_sign_in(self):
        self.signup()
        res = self.login()
        self.assertEqual(res.status_code, 400)
        self.assertIn("pending activation", str(res.data["detail"]))

    def test_active_employee_signs_in_with_code_and_gets_role(self):
        self.signup()
        User.objects.filter(code="482913").update(status=User.Status.ACTIVE, role=User.Role.BRANCH_MANAGER)
        res = self.login()
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["user"]["role"], "branch_manager")
        me = self.client.get(reverse("auth-me"), HTTP_AUTHORIZATION=f"Bearer {res.data['access']}")
        self.assertEqual(me.data["code"], "482913")
        self.assertTrue(me.data["photo"].startswith("/media/profile_photos/"))

    def test_wrong_password_gives_generic_error(self):
        User.objects.create_user("111111", PASSWORD, email="x@mail.test", phone="0700000000", status=User.Status.ACTIVE)
        res = self.login(code="111111", password="nope")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Incorrect", str(res.data["detail"]))

    def test_refresh_rotates_and_issues_new_tokens(self):
        self.signup()
        User.objects.filter(code="482913").update(status=User.Status.ACTIVE)
        refresh = self.login().data["refresh"]
        res = self.client.post(reverse("auth-refresh"), {"refresh": refresh}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertIn("access", res.data)

    def test_refresh_token_for_deleted_user_is_rejected_not_500(self):
        # A refresh token outlives its user (e.g. after a data wipe) — the
        # endpoint must answer 401, not crash on User.DoesNotExist.
        self.signup()
        User.objects.filter(code="482913").update(status=User.Status.ACTIVE)
        refresh = self.login().data["refresh"]
        User.objects.filter(code="482913").delete()
        res = self.client.post(reverse("auth-refresh"), {"refresh": refresh}, format="json")
        self.assertEqual(res.status_code, 401, res.data)


def make_branch(code="909090", password="desk-pass-1", status=Branch.Status.ACTIVE):
    branch = Branch(
        name="Lake House", phone="0700000000", email=f"{code}@b.test",
        location="Nakuru", code=code, status=status,
    )
    branch.set_password(password)
    branch.save()
    return branch


@override_settings(MEDIA_ROOT=MEDIA)
class ReceptionLoginTests(APITestCase):
    """The shop's own code + password opens its shared reception desk — no
    personal employee account needed on the front-desk computer."""

    def setUp(self):
        # Login is throttled per-IP through the cache — reset the counters so
        # each test starts with a fresh allowance.
        cache.clear()

    def login(self, code, password, reception=True):
        return self.client.post(
            reverse("auth-login"), {"code": code, "password": password, "reception": reception}, format="json"
        )

    def test_branch_code_signs_into_its_reception_desk(self):
        branch = make_branch()
        res = self.login(code="909090", password="desk-pass-1")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["user"]["role"], "branch_receptionist")
        self.assertEqual(res.data["user"]["branch"], branch.id)
        self.assertEqual(res.data["user"]["branch_name"], "Lake House")

        desk = User.objects.get(reception_of=branch)
        self.assertEqual(desk.branch, branch)
        # The desk account is shared — a second sign-in reuses it, and its
        # random internal code can't itself sign in (the password is unusable).
        res2 = self.login(code="909090", password="desk-pass-1")
        self.assertEqual(res2.data["user"]["id"], desk.id)
        self.assertEqual(self.login(code=desk.code, password="desk-pass-1").status_code, 400)

        me = self.client.get(reverse("auth-me"), HTTP_AUTHORIZATION=f"Bearer {res.data['access']}")
        self.assertEqual(me.status_code, 200, me.data)
        self.assertEqual(me.data["branch"], branch.id)

    def test_branch_wrong_password_gives_generic_error(self):
        make_branch()
        res = self.login(code="909090", password="nope")
        self.assertEqual(res.status_code, 400)
        self.assertIn("Incorrect", str(res.data["detail"]))

    def test_suspended_branch_cannot_open_its_desk(self):
        make_branch(status=Branch.Status.SUSPENDED)
        res = self.login(code="909090", password="desk-pass-1")
        self.assertEqual(res.status_code, 400)
        self.assertIn("suspended", str(res.data["detail"]))
        self.assertFalse(User.objects.filter(reception_of__isnull=False).exists())

    def test_deleting_the_branch_removes_its_desk_account(self):
        branch = make_branch()
        self.assertEqual(self.login(code="909090", password="desk-pass-1").status_code, 200)
        branch.delete()
        self.assertFalse(User.objects.filter(reception_of__isnull=False).exists())

    def test_branch_code_needs_reception_mode(self):
        make_branch()
        res = self.login(code="909090", password="desk-pass-1", reception=False)
        self.assertEqual(res.status_code, 400)
        self.assertFalse(User.objects.filter(reception_of__isnull=False).exists())

    def test_employee_and_branch_can_share_a_code(self):
        """Same 6 digits, different accounts — the mode decides which page opens."""
        branch = make_branch()
        User.objects.create_user(
            code="909090", password=PASSWORD, first_name="Amina", last_name="Otieno",
            email="amina@mail.test", phone="0712345678",
            role=User.Role.BRANCH_MANAGER, status=User.Status.ACTIVE,
        )
        res = self.login(code="909090", password=PASSWORD, reception=False)
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["user"]["role"], "branch_manager")

        res = self.login(code="909090", password="desk-pass-1")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["user"]["role"], "branch_receptionist")
        self.assertEqual(res.data["user"]["branch"], branch.id)
