import React from 'react'
import { Button, Text, View } from '@tarojs/components'
import { hasStoreLocation, type StoreLocation } from '../constants/store'

type StoreCardProps = {
  location: StoreLocation
  onCall: () => void
  onNavigate: () => void
  onVideo?: () => void
}

export default function StoreCard({ location, onCall, onNavigate, onVideo }: StoreCardProps) {
  const configured = hasStoreLocation(location)
  return (
    <View className={`home-location-card${configured ? '' : ' home-location-card-pending'}`}>
      <View className="home-location-copy">
        <Text className="home-location-label">到店地址</Text>
        <Text className="home-location-name">{location.name}</Text>
        <Text className="home-location-address">
          {configured ? location.address : '暂未配置门店地址，补充后可一键唤起导航。'}
        </Text>
      </View>
      <View className="home-location-actions" onClick={(event) => event.stopPropagation()}>
        <Button className="home-location-btn home-location-btn-secondary" size="mini" onClick={onCall}>
          <Text className="home-location-btn-text">拨打电话</Text>
        </Button>
        {onVideo ? (
          <Button className="home-location-btn home-location-btn-secondary" size="mini" onClick={onVideo}>
            <Text className="home-location-btn-text">视频导航</Text>
          </Button>
        ) : null}
        <Button className="home-location-btn home-location-btn-primary" size="mini" onClick={onNavigate}>
          <Text className="home-location-btn-text">{configured ? '导航去店' : '待配置'}</Text>
        </Button>
      </View>
    </View>
  )
}
