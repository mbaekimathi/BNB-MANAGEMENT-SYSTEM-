from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter(trailing_slash=True)
router.include_root_view = False
router.register("branches", views.BranchViewSet, basename="bnb-branch")
router.register("rooms", views.RoomViewSet, basename="bnb-room")
router.register("room-activities", views.RoomActivityViewSet, basename="bnb-room-activity")
router.register("packages", views.PackageViewSet, basename="bnb-package")
router.register("bookings", views.BookingViewSet, basename="bnb-booking")
router.register("referrals", views.ReferralViewSet, basename="bnb-referral")
router.register("tickets", views.TicketViewSet, basename="bnb-ticket")
router.register("expenses", views.ExpenseViewSet, basename="bnb-expense")
router.register("suppliers", views.SupplierViewSet, basename="bnb-supplier")
router.register("stock-purchases", views.StockPurchaseViewSet, basename="bnb-stock-purchase")
router.register("tills", views.TillViewSet, basename="bnb-till")
router.register("kiosk-items", views.KioskItemViewSet, basename="bnb-kiosk-item")
router.register("kiosk-movements", views.KioskMovementViewSet, basename="bnb-kiosk-movement")
router.register("kiosk-receipts", views.KioskReceiptViewSet, basename="bnb-kiosk-receipt")
router.register("kiosk-purchases", views.KioskPurchaseViewSet, basename="bnb-kiosk-purchase")
router.register("client-clear-requests", views.ClientClearRequestViewSet, basename="bnb-client-clear-request")
router.register("credit-transfers", views.CreditTransferViewSet, basename="bnb-credit-transfer")
router.register("kra-codes", views.KraCodeViewSet, basename="bnb-kra-code")

urlpatterns = [
    path("my-branch/", views.BranchProfileView.as_view(), name="my-branch"),
    path("report-approval/", views.ReportApprovalView.as_view(), name="report-approval"),
    path("my-branch/sheet-sync/", views.BranchSheetSyncView.as_view(), name="my-branch-sheet-sync"),
    path("clients/<str:key>/", views.ClientPortalView.as_view(), name="client-portal"),
    path("clients/<str:key>/clear/", views.ClientClearView.as_view(), name="client-clear"),
    path("data-reset/", views.DataResetView.as_view(), name="data-reset"),
    *router.urls,
]
