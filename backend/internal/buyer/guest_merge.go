package buyer

import (
	"fmt"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"second-hand-market-backend/backend/internal/model"
)

// OwnerKey identifies a signed-in buyer's favorites and history.
func OwnerKey(buyerID uint64) string {
	return fmt.Sprintf("B:%d", buyerID)
}

// DeviceOwnerKey identifies a guest's favorites and history.
func DeviceOwnerKey(deviceID string) string {
	return fmt.Sprintf("D:%s", deviceID)
}

// GuestMergeResult describes the records transferred in one completed merge.
type GuestMergeResult struct {
	FavoritesCount int
	HistoriesCount int
	MergedAt       time.Time
}

type guestMerge struct {
	buyerID  uint64
	deviceID string
	at       time.Time
}

// MergeGuest transfers a device's active records and binds it to the buyer
// in one transaction. Counters are returned only after a successful commit.
func MergeGuest(db *gorm.DB, buyerID uint64, deviceID string) (GuestMergeResult, error) {
	m := guestMerge{buyerID: buyerID, deviceID: deviceID, at: time.Now()}
	var result GuestMergeResult
	err := db.Transaction(func(tx *gorm.DB) error {
		var err error
		result.FavoritesCount, err = m.mergeFavorites(tx)
		if err != nil {
			return err
		}
		result.HistoriesCount, err = m.mergeHistories(tx)
		if err != nil {
			return err
		}
		return m.bindDevice(tx)
	})
	if err != nil {
		return GuestMergeResult{}, err
	}
	result.MergedAt = m.at
	return result, nil
}

func (m guestMerge) mergeFavorites(tx *gorm.DB) (int, error) {
	deviceOwner := DeviceOwnerKey(m.deviceID)
	buyerOwner := OwnerKey(m.buyerID)
	var favorites []model.BuyerFavorite
	// Completing a merge deactivates the source. Older servers sometimes
	// reactivated a favorite without clearing its previous merge timestamp.
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("owner_key = ? AND is_active = ?", deviceOwner, true).Order("product_id ASC").Find(&favorites).Error; err != nil {
		return 0, err
	}
	for _, src := range favorites {
		var dst model.BuyerFavorite
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_key = ? AND product_id = ?", buyerOwner, src.ProductID).First(&dst).Error
		if err == gorm.ErrRecordNotFound {
			if err := tx.Create(&model.BuyerFavorite{
				OwnerType:  model.OwnerTypeBuyer,
				OwnerKey:   buyerOwner,
				BuyerID:    &m.buyerID,
				ProductID:  src.ProductID,
				MerchantID: src.MerchantID,
				IsActive:   true,
			}).Error; err != nil {
				return 0, err
			}
		} else if err != nil {
			return 0, err
		} else if !dst.IsActive {
			if err := tx.Model(&model.BuyerFavorite{}).Where("id = ?", dst.ID).Updates(map[string]interface{}{
				"is_active": true, "merchant_id": src.MerchantID,
			}).Error; err != nil {
				return 0, err
			}
		}
		if err := tx.Model(&model.BuyerFavorite{}).Where("id = ?", src.ID).Updates(map[string]interface{}{
			"is_active": false, "merge_target_buyer_id": m.buyerID, "merged_at": &m.at,
		}).Error; err != nil {
			return 0, err
		}
	}
	return len(favorites), nil
}

func (m guestMerge) mergeHistories(tx *gorm.DB) (int, error) {
	deviceOwner := DeviceOwnerKey(m.deviceID)
	buyerOwner := OwnerKey(m.buyerID)
	var histories []model.BuyerHistory
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("owner_key = ? AND is_active = ? AND merge_target_buyer_id IS NULL", deviceOwner, true).Order("product_id ASC").Find(&histories).Error; err != nil {
		return 0, err
	}
	for _, src := range histories {
		var dst model.BuyerHistory
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("owner_key = ? AND product_id = ?", buyerOwner, src.ProductID).First(&dst).Error
		if err == gorm.ErrRecordNotFound {
			if err := tx.Create(&model.BuyerHistory{
				OwnerType:     model.OwnerTypeBuyer,
				OwnerKey:      buyerOwner,
				BuyerID:       &m.buyerID,
				ProductID:     src.ProductID,
				MerchantID:    src.MerchantID,
				FirstViewedAt: src.FirstViewedAt,
				LastViewedAt:  src.LastViewedAt,
				ViewCount:     src.ViewCount,
				IsActive:      true,
			}).Error; err != nil {
				return 0, err
			}
		} else if err != nil {
			return 0, err
		} else {
			firstViewed := dst.FirstViewedAt
			if src.FirstViewedAt.Before(firstViewed) {
				firstViewed = src.FirstViewedAt
			}
			lastViewed := dst.LastViewedAt
			if src.LastViewedAt.After(lastViewed) {
				lastViewed = src.LastViewedAt
			}
			if err := tx.Model(&model.BuyerHistory{}).Where("id = ?", dst.ID).Updates(map[string]interface{}{
				"is_active":       true,
				"merchant_id":     src.MerchantID,
				"first_viewed_at": firstViewed,
				"last_viewed_at":  lastViewed,
				"view_count":      dst.ViewCount + src.ViewCount,
			}).Error; err != nil {
				return 0, err
			}
		}
		if err := tx.Model(&model.BuyerHistory{}).Where("id = ?", src.ID).Updates(map[string]interface{}{
			"is_active": false, "merge_target_buyer_id": m.buyerID, "merged_at": &m.at,
		}).Error; err != nil {
			return 0, err
		}
	}
	return len(histories), nil
}

func (m guestMerge) bindDevice(tx *gorm.DB) error {
	var binding model.BuyerDeviceBinding
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("device_id = ? AND buyer_id = ?", m.deviceID, m.buyerID).First(&binding).Error
	if err == gorm.ErrRecordNotFound {
		return tx.Create(&model.BuyerDeviceBinding{
			DeviceID: m.deviceID, BuyerID: m.buyerID,
			FirstBindAt: m.at, LastBindAt: m.at, LastMergeAt: &m.at,
		}).Error
	}
	if err != nil {
		return err
	}
	return tx.Model(&model.BuyerDeviceBinding{}).Where("id = ?", binding.ID).Updates(map[string]interface{}{
		"last_bind_at": m.at, "last_merge_at": &m.at,
	}).Error
}
