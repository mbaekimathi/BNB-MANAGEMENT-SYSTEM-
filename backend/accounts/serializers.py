import re

from django.conf import settings
from django.contrib.auth import password_validation
from django.core.exceptions import ObjectDoesNotExist
from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers
from rest_framework_simplejwt.exceptions import InvalidToken
from rest_framework_simplejwt.serializers import TokenRefreshSerializer as BaseTokenRefreshSerializer
from rest_framework_simplejwt.tokens import RefreshToken

from bnb.models import Branch

from .models import User, six_digit_code

MAX_PHOTO_BYTES = 3 * 1024 * 1024
PIN_RE = re.compile(r"\d{6,}")


class UserSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(source="get_full_name", read_only=True)
    role_label = serializers.CharField(source="get_role_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    branch_detail = serializers.SerializerMethodField()
    photo = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            "id", "code", "email", "first_name", "last_name", "full_name", "phone", "photo",
            "role", "role_label", "status", "status_label", "branch", "branch_name", "branch_detail",
            "reception_of", "last_login", "created_at",
        ]
        read_only_fields = fields

    def get_photo(self, obj):
        if not obj.photo:
            return None
        return obj.photo.url

    def get_branch_detail(self, obj):
        if not obj.branch_id:
            return None
        b = obj.branch
        themes = getattr(getattr(b, "settings", None), "role_themes", None) or {}
        return {
            "id": b.id,
            "name": b.name,
            "code": b.code,
            "location": b.location,
            "phone": b.phone,
            "email": b.email,
            "photo": b.photo.url if b.photo else None,
            "theme": themes.get(obj.role) or None,
        }


class RegisterSerializer(serializers.ModelSerializer):
    code = serializers.CharField(validators=[six_digit_code])
    password = serializers.CharField(write_only=True, trim_whitespace=False)
    confirm_password = serializers.CharField(write_only=True, trim_whitespace=False)
    photo = serializers.ImageField(required=False, allow_null=True)

    class Meta:
        model = User
        fields = ["first_name", "last_name", "email", "phone", "code", "password", "confirm_password", "photo"]
        extra_kwargs = {
            "first_name": {"required": True, "allow_blank": False},
            "last_name": {"required": True, "allow_blank": False},
            "phone": {"required": True, "allow_blank": False},
        }

    def validate_email(self, value):
        value = value.strip().lower()
        if User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return value

    def validate_code(self, value):
        # Employee and branch codes are separate namespaces — only the user
        # table makes an employee code unavailable.
        if User.objects.filter(code=value).exists():
            raise serializers.ValidationError("This code is already taken. Please choose another one.")
        return value

    def validate_phone(self, value):
        value = value.strip()
        digits = value.lstrip("+").replace(" ", "").replace("-", "")
        if not digits.isdigit() or not 9 <= len(digits) <= 15:
            raise serializers.ValidationError("Enter a valid phone number.")
        return value

    def validate_photo(self, value):
        if value and value.size > MAX_PHOTO_BYTES:
            raise serializers.ValidationError("The picture must be smaller than 3 MB.")
        return value

    def validate(self, attrs):
        if attrs["password"] != attrs.pop("confirm_password"):
            raise serializers.ValidationError({"confirm_password": "Passwords do not match."})
        password = attrs["password"]
        if PIN_RE.fullmatch(password):
            return attrs
        candidate = User(**{k: v for k, v in attrs.items() if k not in ("password", "photo")})
        try:
            password_validation.validate_password(password, candidate)
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"password": list(exc.messages)})
        return attrs

    def create(self, validated_data):
        photo = validated_data.pop("photo", None)
        user = User.objects.create_user(
            role=User.Role.BRANCH_EMPLOYEE, status=User.Status.PENDING, **validated_data
        )
        if photo:
            user.photo.save(photo.name, photo, save=True)
        return user


class LoginSerializer(serializers.Serializer):
    code = serializers.CharField(validators=[six_digit_code])
    password = serializers.CharField(trim_whitespace=False)
    remember_me = serializers.BooleanField(default=False)
    # Employee and branch codes are separate namespaces (a shop's code may
    # equal an employee's) — the form's mode says which account to open.
    reception = serializers.BooleanField(default=False)

    def validate(self, attrs):
        code, password = attrs["code"], attrs["password"]
        if attrs["reception"]:
            # The shop's own code + password opens that branch's reception
            # desk — the front-desk computer needs no personal employee login.
            branch = Branch.objects.filter(code=code).first()
            if branch is None or not branch.check_password(password):
                raise serializers.ValidationError({"detail": "Incorrect code or password."})
            if branch.status != Branch.Status.ACTIVE:
                raise serializers.ValidationError(
                    {"detail": "This branch is suspended. Please contact head office.", "code": "suspended"}
                )
            user = branch.reception_account()
        else:
            user = User.objects.filter(code=code).first()
            if not user or not user.check_password(password):
                raise serializers.ValidationError({"detail": "Incorrect code or password."})
        if user.status == User.Status.PENDING:
            raise serializers.ValidationError(
                {"detail": "Your account is pending activation. Please wait for it to be approved.", "code": "pending"}
            )
        if not user.can_sign_in:
            raise serializers.ValidationError(
                {"detail": "Your account is suspended. Please contact your manager.", "code": "suspended"}
            )
        attrs["user"] = user
        return attrs

    def tokens_for(self, user, remember_me):
        refresh = RefreshToken.for_user(user)
        if remember_me:
            refresh.set_exp(lifetime=settings.SIMPLE_JWT["REMEMBER_ME_REFRESH_LIFETIME"])
        refresh["role"] = user.role
        return {"access": str(refresh.access_token), "refresh": str(refresh)}


class TokenRefreshSerializer(BaseTokenRefreshSerializer):
    def validate(self, attrs):
        try:
            return super().validate(attrs)
        except ObjectDoesNotExist:
            # Token belongs to a user that no longer exists (e.g. after a data
            # wipe) — reject it as invalid instead of crashing with a 500.
            raise InvalidToken("Token contained no recognizable user identification")
