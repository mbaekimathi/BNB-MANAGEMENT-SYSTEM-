"""WSGI entry point for cPanel "Setup Python App".

Set this as the "Application startup file" in cPanel — its generated
passenger_wsgi.py loads it and calls the WSGI callable ``application``.
The Django project lives in backend/ with settings at config.settings.
"""
import os
import sys

APP_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(APP_ROOT, "backend"))

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

from django.core.wsgi import get_wsgi_application

application = get_wsgi_application()
