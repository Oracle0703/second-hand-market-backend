package buyer

import (
	"strings"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"second-hand-market-backend/backend/internal/model"
)

func TestMergeGuestRollsBackAndRetryIsIdempotent(t *testing.T) {
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	must(err)
	sqlDB, err := db.DB()
	must(err)
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { sqlDB.Close() })
	must(db.AutoMigrate(&model.BuyerFavorite{}, &model.BuyerHistory{}, &model.BuyerDeviceBinding{}))

	buyerID, deviceID := uint64(42), "guest-device"
	first := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	last := first.Add(3 * time.Hour)
	favorite := model.BuyerFavorite{
		OwnerType: model.OwnerTypeDevice, OwnerKey: DeviceOwnerKey(deviceID), DeviceID: &deviceID,
		ProductID: 7, MerchantID: 1, IsActive: true,
	}
	guest := model.BuyerHistory{
		OwnerType: model.OwnerTypeDevice, OwnerKey: DeviceOwnerKey(deviceID), DeviceID: &deviceID,
		ProductID: 7, MerchantID: 1, IsActive: true, ViewCount: 2,
		FirstViewedAt: first, LastViewedAt: first.Add(time.Hour),
	}
	existing := model.BuyerHistory{
		OwnerType: model.OwnerTypeBuyer, OwnerKey: OwnerKey(buyerID), BuyerID: &buyerID,
		ProductID: 7, MerchantID: 1, IsActive: true, ViewCount: 3,
		FirstViewedAt: first.Add(2 * time.Hour), LastViewedAt: last,
	}
	must(db.Create(&favorite).Error)
	must(db.Create(&guest).Error)
	must(db.Create(&existing).Error)

	// Fail the last write, after a new favorite and an existing history have changed.
	must(db.Exec(`CREATE TRIGGER fail_binding BEFORE INSERT ON buyer_device_bindings
		BEGIN SELECT RAISE(ABORT, 'binding failed'); END`).Error)
	failed, err := MergeGuest(db, buyerID, deviceID)
	if err == nil || !strings.Contains(err.Error(), "binding failed") || failed != (GuestMergeResult{}) {
		t.Fatalf("expected binding failure and no committed counts, got %+v, %v", failed, err)
	}
	var srcFavorite model.BuyerFavorite
	var srcHistory, dstHistory model.BuyerHistory
	var dstFavorites int64
	must(db.First(&srcFavorite, favorite.ID).Error)
	must(db.First(&srcHistory, guest.ID).Error)
	must(db.First(&dstHistory, existing.ID).Error)
	must(db.Model(&model.BuyerFavorite{}).Where("owner_key = ?", OwnerKey(buyerID)).Count(&dstFavorites).Error)
	if !srcFavorite.IsActive || srcFavorite.MergedAt != nil || srcFavorite.MergeTargetBuyerID != nil ||
		!srcHistory.IsActive || srcHistory.MergedAt != nil || srcHistory.MergeTargetBuyerID != nil {
		t.Fatalf("guest rows changed after rollback: %+v, %+v", srcFavorite, srcHistory)
	}
	if dstFavorites != 0 || dstHistory.ViewCount != existing.ViewCount || !dstHistory.FirstViewedAt.Equal(existing.FirstViewedAt) {
		t.Fatalf("buyer rows changed after rollback: favorites=%d, history=%+v", dstFavorites, dstHistory)
	}

	must(db.Exec("DROP TRIGGER fail_binding").Error)
	merged, err := MergeGuest(db, buyerID, deviceID)
	must(err)
	if merged.FavoritesCount != 1 || merged.HistoriesCount != 1 || merged.MergedAt.IsZero() {
		t.Fatalf("unexpected retry result: %+v", merged)
	}
	var binding model.BuyerDeviceBinding
	must(db.Where("buyer_id = ? AND device_id = ?", buyerID, deviceID).First(&binding).Error)
	if binding.LastMergeAt == nil || !binding.LastMergeAt.Equal(merged.MergedAt) {
		t.Fatalf("binding timestamp does not match merge: %+v", binding)
	}
	repeated, err := MergeGuest(db, buyerID, deviceID)
	must(err)
	if repeated.FavoritesCount != 0 || repeated.HistoriesCount != 0 {
		t.Fatalf("guest data merged twice: %+v", repeated)
	}
	var dstFavorite model.BuyerFavorite
	must(db.Where("owner_key = ? AND product_id = ?", OwnerKey(buyerID), favorite.ProductID).First(&dstFavorite).Error)
	must(db.First(&dstHistory, existing.ID).Error)
	if !dstFavorite.IsActive || dstHistory.ViewCount != 5 || !dstHistory.FirstViewedAt.Equal(first) || !dstHistory.LastViewedAt.Equal(last) {
		t.Fatalf("unexpected final buyer records: %+v, %+v", dstFavorite, dstHistory)
	}
}
