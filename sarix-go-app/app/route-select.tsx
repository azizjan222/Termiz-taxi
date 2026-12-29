import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import Constants from 'expo-constants';
import { useTranslation } from 'react-i18next';

import { Icon, type IconName } from '../src/components/Icon';
import { listCities, listRoutes, type Route } from '../src/api/orders';
import { listAddresses, type SavedAddress } from '../src/api/addresses';
import { suggestAddress, geocodeAddress } from '../src/services/geocoding';
import { resolveRouteCity } from '../src/services/cityResolver';
import { searchSurxondaryoPlaces, type LocalPlace } from '../src/data/surxondaryoPlaces';
import { useOrderStore } from '../src/store/order';
import { useThemeStore } from '../src/store/theme';
import { typography, spacing, radius } from '../src/theme';
import type { ThemeColors } from '../src/theme/colors-themed';
import * as Location from 'expo-location';
import { longHaulDestinations } from '../src/utils/longHaul';
import { formatDistance, isFiniteCoord, type Coords } from '../src/utils/orderMap';
import { suggestLang } from '../src/utils/yandexLocale';

// Approximate centers of Surxondaryo cities/districts, used as a fallback origin
// when the passenger picked a bare city name without a map pin.
const SURXONDARYO_CITY_COORDS: Record<string, Coords> = {
  termiz: { lat: 37.2242, lon: 67.2783 },
  termez: { lat: 37.2242, lon: 67.2783 },
  термиз: { lat: 37.2242, lon: 67.2783 },
  термез: { lat: 37.2242, lon: 67.2783 },
  denov: { lat: 38.2675, lon: 67.8989 },
  denau: { lat: 38.2675, lon: 67.8989 },
  денов: { lat: 38.2675, lon: 67.8989 },
  денау: { lat: 38.2675, lon: 67.8989 },
  sariosiyo: { lat: 38.4083, lon: 67.9439 },
  sariasiya: { lat: 38.4083, lon: 67.9439 },
  сариосиё: { lat: 38.4083, lon: 67.9439 },
  сариасия: { lat: 38.4083, lon: 67.9439 },
  uzun: { lat: 38.3564, lon: 67.9881 },
  узун: { lat: 38.3564, lon: 67.9881 },
  shorchi: { lat: 37.9994, lon: 67.7889 },
  шўрчи: { lat: 37.9994, lon: 67.7889 },
  шурчи: { lat: 37.9994, lon: 67.7889 },
  qumqorgon: { lat: 37.8286, lon: 67.5719 },
  қумқўрғон: { lat: 37.8286, lon: 67.5719 },
  кумкурган: { lat: 37.8286, lon: 67.5719 },
  jarqorgon: { lat: 37.5086, lon: 67.4189 },
  жарқўрғон: { lat: 37.5086, lon: 67.4189 },
  джаркурган: { lat: 37.5086, lon: 67.4189 },
  boysun: { lat: 38.2061, lon: 67.1986 },
  бойсун: { lat: 38.2061, lon: 67.1986 },
  байсун: { lat: 38.2061, lon: 67.1986 },
  sherobod: { lat: 37.6681, lon: 67.0086 },
  шеробод: { lat: 37.6681, lon: 67.0086 },
  шерабад: { lat: 37.6681, lon: 67.0086 },
  muzrabot: { lat: 37.4567, lon: 66.9681 },
  музработ: { lat: 37.4567, lon: 66.9681 },
  музрабад: { lat: 37.4567, lon: 66.9681 },
  angor: { lat: 37.4547, lon: 67.1536 },
  ангор: { lat: 37.4547, lon: 67.1536 },
  qiziriq: { lat: 37.5906, lon: 67.2836 },
  қизириқ: { lat: 37.5906, lon: 67.2836 },
  кизирик: { lat: 37.5906, lon: 67.2836 },
  bandixon: { lat: 37.8489, lon: 67.3672 },
  бандихон: { lat: 37.8489, lon: 67.3672 },
  oltinsoy: { lat: 38.1917, lon: 67.6908 },
  олтинсой: { lat: 38.1917, lon: 67.6908 },
  алтынсай: { lat: 38.1917, lon: 67.6908 },
  shargun: { lat: 38.5453, lon: 67.9342 },
  шарғун: { lat: 38.5453, lon: 67.9342 },
  шаргун: { lat: 38.5453, lon: 67.9342 },
};

function lookupCityCoords(city?: string | null): Coords | null {
  if (!city) return null;
  const normalized = city
    .toLowerCase()
    .replace(/['’`ʻʼ\s-]/g, '')
    .replace(/tumani|shahri|tuman|shahar|тумани|шаҳри|район|город/g, '');
  for (const [key, coords] of Object.entries(SURXONDARYO_CITY_COORDS)) {
    if (normalized.includes(key)) return coords;
  }
  return null;
}

type Field = 'from' | 'to';

/**
 * Route selection screen (Yandex-Go style):
 *  - Two-field card at top: pickup + destination with inline TextInput for
 *    the active field (no separate search box)
 *  - "Xarita" button on each row to pick via map
 *  - Yandex Suggest results with description + distance
 *  - Curated Surxondaryo places
 *
 * Identical layout for taxi and parcel; only labels change.
 */
export default function RouteSelectScreen() {
  const { t } = useTranslation();
  const { mode } = useLocalSearchParams<{ mode: 'from' | 'to' }>();
  const orderStore = useOrderStore();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const isParcel = orderStore.serviceType === 'parcel';

  const [active, setActive] = useState<Field>(mode === 'from' ? 'from' : 'to');
  const [cities, setCities] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [suggestions, setSuggestions] = useState<{ title: string; subtitle: string; distance?: string }[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [userGps, setUserGps] = useState<Coords | null>(null);

  const fromInputRef = useRef<TextInput>(null);
  const toInputRef = useRef<TextInput>(null);

  useEffect(() => {
    listCities().then(setCities).catch(() => setCities([]));
    listAddresses().then(setSavedAddresses).catch(() => setSavedAddresses([]));
    // The route table is what carries real road distances, so it is also what decides which
    // destinations are long-haul. A failure here just means no filtering (see below).
    listRoutes()
      .then(({ routes }) => setRoutes(routes || []))
      .catch(() => setRoutes([]));

    // Silently read current GPS (only if permission is already granted) so distance
    // hints in address search are measured from the user's real location.
    let activeMount = true;
    (async () => {
      try {
        const perm = await Location.getForegroundPermissionsAsync();
        if (perm.status !== 'granted' || !activeMount) return;
        const last = await Location.getLastKnownPositionAsync();
        if (last && activeMount && isFiniteCoord(last.coords.latitude, last.coords.longitude)) {
          setUserGps({ lat: last.coords.latitude, lon: last.coords.longitude });
        }
        const cur = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        if (cur && activeMount && isFiniteCoord(cur.coords.latitude, cur.coords.longitude)) {
          setUserGps({ lat: cur.coords.latitude, lon: cur.coords.longitude });
        }
      } catch {}
    })();
    return () => {
      activeMount = false;
    };
  }, []);

  // Reference coordinates for approximate distance in search suggestions:
  //  - Choosing destination ('to'): measure from pickup coordinates -> pickup city -> GPS.
  //  - Choosing pickup ('from'): measure from current GPS -> existing pickup coordinates.
  const searchOrigin = useMemo<Coords | null>(() => {
    const pickupCoords = isFiniteCoord(orderStore.fromLat, orderStore.fromLon)
      ? { lat: orderStore.fromLat as number, lon: orderStore.fromLon as number }
      : null;
    if (active === 'to') {
      return pickupCoords ?? lookupCityCoords(orderStore.fromCity) ?? userGps;
    }
    return userGps ?? pickupCoords;
  }, [active, orderStore.fromLat, orderStore.fromLon, orderStore.fromCity, userGps]);

  // Focus the active field's input. Both inputs stay mounted (we never swap a
  // TextInput for a Text), so moving focus between them keeps the keyboard up
  // instead of dismissing + reopening it (which caused the open/close flicker).
  useEffect(() => {
    const ref = active === 'from' ? fromInputRef : toInputRef;
    const id = setTimeout(() => ref.current?.focus(), 50);
    return () => clearTimeout(id);
  }, [active]);

  // Debounced Yandex Suggest search
  useEffect(() => {
    if (search.length < 2) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    const matchesCity = cities.some((c) => c.toLowerCase() === search.toLowerCase());
    if (matchesCity) {
      setShowSuggestions(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoadingSuggestions(true);
      try {
        const results = await suggestAddressRich(search, searchOrigin, {
          km: t('driverMap.unitKm'),
          m: t('driverMap.unitM'),
        });
        if (!cancelled) {
          setSuggestions(results);
          setShowSuggestions(results.length > 0);
        }
      } catch {
        if (!cancelled) setSuggestions([]);
      } finally {
        if (!cancelled) setLoadingSuggestions(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search, cities, searchOrigin, t]);

  const proceed = useCallback(() => {
    router.replace(orderStore.serviceType === 'parcel' ? '/tariff' : '/new-order');
  }, [orderStore.serviceType]);

  const matchCity = useCallback(
    (text: string, fallback: string) => resolveRouteCity(text, cities, fallback),
    [cities]
  );

  const applySelection = useCallback(
    (field: Field, city: string, address: string, lat?: number, lon?: number) => {
      // ALWAYS write the coordinate pair, using null when this selection has none.
      // Previously coordinates were only written when provided, so picking a plain city
      // row kept the pin from an earlier (possibly abandoned) order and the driver was
      // sent to a completely different district than the city shown on the order.
      if (field === 'from') {
        orderStore.setField('fromCity', city);
        orderStore.setField('fromAddress', address);
        orderStore.setField('fromLat', lat ?? null);
        orderStore.setField('fromLon', lon ?? null);
      } else {
        orderStore.setField('toCity', city);
        orderStore.setField('toAddress', address);
        orderStore.setField('toLat', lat ?? null);
        orderStore.setField('toLon', lon ?? null);
      }
      setSearch('');
      setShowSuggestions(false);

      // Require a real CITY on both sides before advancing, not merely an address.
      //
      // Every screen after this one quotes a price from (fromCity, toCity), so an address
      // whose city never resolved — a suggestion whose geocode came back empty, a map pin
      // in an unnamed area — used to advance into a screen that had nothing to quote. For a
      // parcel that meant /tariff, which latched on "Yuklanmoqda..." forever. Staying on
      // this screen instead lets the passenger pick the side that is actually missing.
      const otherCity = field === 'from' ? orderStore.toCity : orderStore.fromCity;
      if (city && otherCity) proceed();
      else setActive(city ? (field === 'from' ? 'to' : 'from') : field);
    },
    [orderStore, proceed]
  );

  const handleSelectCity = (city: string) => applySelection(active, city, '');

  // Yandex Suggest returns only title/subtitle text — no coordinates — so a suggestion
  // picked here used to land with lat/lon null. The passenger had chosen a precise
  // address and the order still went out with no pickup pin, leaving the driver with
  // nothing but a city name to navigate to. Resolve the coordinates the same way
  // handleSelectPlace does before committing the selection.
  const handleSelectAddress = useCallback(
    async (address: string) => {
      const field = active;
      let lat: number | undefined;
      let lon: number | undefined;
      try {
        const results = await geocodeAddress(address);
        if (results.length > 0) {
          lat = results[0].lat;
          lon = results[0].lon;
        }
      } catch {
        // Geocoding is best-effort: a failure must not block the selection, it just
        // means this order has no pin (same as picking a bare city).
      }
      applySelection(field, matchCity(address, address.split(',')[0].trim()), address, lat, lon);
    },
    [active, applySelection, matchCity]
  );
  const handleSelectSaved = (a: SavedAddress) =>
    applySelection(
      active,
      matchCity(a.address, a.address.split(',')[0].trim()),
      a.address,
      a.latitude ?? undefined,
      a.longitude ?? undefined
    );

  const handleSelectPlace = useCallback(
    async (place: LocalPlace) => {
      let addressText = place.name;
      let lat: number | undefined;
      let lon: number | undefined;
      try {
        const results = await geocodeAddress(`${place.name}, Surxondaryo`);
        if (results.length > 0) {
          addressText = results[0].address || place.name;
          lat = results[0].lat;
          lon = results[0].lon;
        }
      } catch {}
      applySelection(active, matchCity(addressText, place.name), addressText, lat, lon);
    },
    [active, applySelection, matchCity]
  );

  // Activate a field and clear search
  const activateField = (field: Field) => {
    setActive(field);
    setSearch('');
    setShowSuggestions(false);
  };

  const fromValue = orderStore.fromAddress || orderStore.fromCity || '';
  const toValue = orderStore.toAddress || orderStore.toCity || '';
  const fromCaption = t(isParcel ? 'routeSelect.fromParcel' : 'routeSelect.fromTaxi');
  const toCaption = t(isParcel ? 'orderEntry.deliveryAddress' : 'orderEntry.finalAddress');
  const fromPlaceholder = t(isParcel ? 'routeSelect.fromParcelPlaceholder' : 'routeSelect.fromPlaceholder');
  const toPlaceholder = t(isParcel ? 'orderEntry.whereToParcel' : 'orderEntry.whereTo');

  // Destinations at least LONG_HAUL_MIN_KM from the pickup, nearest first. Shared with the
  // map screen's quick picks so both lists agree on what counts as a long trip.
  const longHaul = useMemo(
    () => longHaulDestinations(routes, orderStore.fromCity),
    [routes, orderStore.fromCity]
  );

  /**
   * Whether the destination list is being narrowed to long-haul cities.
   *
   * Only while choosing the DESTINATION, and only if the filter actually found something.
   * An empty list would be worse than an unfiltered one — the pickup may be somewhere with
   * no route rows at all (or `fromCity` may be a geocoded district name like "Boysun", or
   * the literal "Joriy joylashuv"), and in that case offering nothing to tap would leave the
   * passenger unable to order at all.
   */
  const longHaulActive = active === 'to' && longHaul.length > 0;

  // Filter cities and places based on search
  const searchable = longHaulActive ? longHaul.map((d) => d.city) : cities;
  const filteredCities = searchable.filter((c) =>
    c.toLowerCase().includes(search.toLowerCase())
  );
  const localPlaces = searchSurxondaryoPlaces(search, cities);

  /** Road distance to a destination, when the long-haul filter is what listed it. */
  const kmTo = (city: string) => longHaul.find((d) => d.city === city)?.km;

  type Row =
    | { type: 'header'; key: string; labelKey: string }
    | { type: 'city'; key: string; name: string }
    | { type: 'place'; key: string; place: LocalPlace }
    | { type: 'suggest'; key: string; item: { title: string; subtitle: string; distance?: string } };

  const rows: Row[] = [];

  if (showSuggestions && suggestions.length > 0) {
    rows.push({ type: 'header', key: 'h-suggest', labelKey: 'routeSelect.suggestedAddresses' });
    suggestions.forEach((s, i) => rows.push({ type: 'suggest', key: `s-${i}`, item: s }));
  } else {
    if (filteredCities.length > 0) {
      rows.push({ type: 'header', key: 'h-cities', labelKey: 'routeSelect.suggestedAddresses' });
      filteredCities.forEach((c) => rows.push({ type: 'city', key: `c-${c}`, name: c }));
    }
    if (localPlaces.length > 0 && search.length >= 2) {
      rows.push({ type: 'header', key: 'h-places', labelKey: 'routeSelect.places' });
      localPlaces.slice(0, 8).forEach((p) => rows.push({ type: 'place', key: `p-${p.name}`, place: p }));
    }
  }

  // Suggest results come back in the user's language (see src/utils/yandexLocale.ts), so
  // match the Uzbek, Russian and English wording for each place type — otherwise every
  // result falls back to the generic pin.
  const getSuggestIcon = (subtitle: string): IconName => {
    const s = subtitle.toLowerCase();
    if (
      s.includes('avtovokzal') || s.includes('avtostan') || s.includes('bekat') ||
      s.includes('автовокзал') || s.includes('автостан') || s.includes('остановк') ||
      s.includes('bus station') || s.includes('bus stop')
    ) {
      return 'bus';
    }
    if (
      s.includes('stansiya') || s.includes('temir') ||
      s.includes('станция') || s.includes('вокзал') ||
      s.includes('railway') || s.includes('train station')
    ) {
      return 'target';
    }
    return 'location';
  };

  const renderHeader = () => (
    <View>
      {/* Two-field card with inline inputs */}
      <View style={styles.fieldCard}>
        {/* FROM row */}
        <TouchableOpacity
          style={[styles.fieldRow, active === 'from' && styles.fieldRowActive]}
          onPress={() => fromInputRef.current?.focus()}
          activeOpacity={0.9}
        >
          <View style={[styles.fieldIconTile, { backgroundColor: colors.primary50 }]}>
            <Icon name="run" size={16} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.fieldCaption}>{fromCaption}</Text>
            <TextInput
              ref={fromInputRef}
              style={styles.fieldInput}
              placeholder={fromPlaceholder}
              placeholderTextColor={colors.textMuted}
              value={active === 'from' ? search : fromValue}
              onChangeText={setSearch}
              onFocus={() => activateField('from')}
              numberOfLines={1}
            />
          </View>
          <TouchableOpacity
            style={styles.mapPill}
            onPress={() => router.back()}
            activeOpacity={0.85}
          >
            <Text style={styles.mapPillText}>{t('routeSelect.map')}</Text>
          </TouchableOpacity>
        </TouchableOpacity>

        <View style={styles.fieldDivider} />

        {/* TO row */}
        <TouchableOpacity
          style={[styles.fieldRow, active === 'to' && styles.fieldRowActive]}
          onPress={() => toInputRef.current?.focus()}
          activeOpacity={0.9}
        >
          <View style={[styles.fieldIconTile, { backgroundColor: colors.primary50 }]}>
            <Icon name="flag" size={16} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.fieldCaption}>{toCaption}</Text>
            <TextInput
              ref={toInputRef}
              style={styles.fieldInput}
              placeholder={toPlaceholder}
              placeholderTextColor={colors.textMuted}
              value={active === 'to' ? search : toValue}
              onChangeText={setSearch}
              onFocus={() => activateField('to')}
              numberOfLines={1}
            />
          </View>
          <TouchableOpacity
            style={styles.mapPill}
            onPress={() => router.push({ pathname: '/order-entry', params: { pick: 'to' } })}
            activeOpacity={0.85}
          >
            <Text style={styles.mapPillText}>{t('routeSelect.map')}</Text>
          </TouchableOpacity>
        </TouchableOpacity>
      </View>

      {/* Saved addresses */}
      {savedAddresses.length > 0 && (
        <View style={styles.savedSection}>
          {savedAddresses.slice(0, 4).map((a) => (
            <TouchableOpacity
              key={a.id}
              style={styles.savedItem}
              onPress={() => handleSelectSaved(a)}
              activeOpacity={0.7}
            >
              <View style={styles.savedIconTile}>
                <Icon
                  name={(a.label || '').toLowerCase().includes('uy') ? 'home' : 'pin'}
                  size={16}
                  color={colors.primary}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.savedLabel} numberOfLines={1}>
                  {a.label || a.address.split(',')[0]}
                </Text>
                <Text style={styles.savedSub} numberOfLines={1}>{a.address}</Text>
              </View>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {loadingSuggestions && (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={styles.loadingText}>{t('routeSelect.searching')}</Text>
        </View>
      )}
    </View>
  );

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Drag handle */}
      <View style={styles.handleWrap}>
        <View style={styles.handle} />
      </View>

      {/* Fixed input card OUTSIDE the FlatList. Keeping the TextInputs mounted here
          (instead of passing renderHeader as ListHeaderComponent) prevents the list's
          per-keystroke re-render from remounting them — which previously dropped the
          keyboard and scrambled what the user was typing. */}
      {renderHeader()}

      <FlatList
        data={rows}
        keyExtractor={(item) => item.key}
        renderItem={({ item }) => {
          if (item.type === 'header') {
            return <Text style={styles.sectionTitle}>{t(item.labelKey)}</Text>;
          }
          if (item.type === 'city') {
            return (
              <TouchableOpacity
                style={styles.resultItem}
                onPress={() => handleSelectCity(item.name)}
                activeOpacity={0.7}
              >
                <View style={styles.resultIconWrap}>
                  <Icon name="location" size={18} color={colors.textSecondary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.resultTitle}>{item.name}</Text>
                  <Text style={styles.resultSub}>{t('cities.region')}</Text>
                </View>
                {/* Show the distance when it is the reason the city is on the list, so the
                    shortened list reads as deliberate rather than as missing entries. */}
                {kmTo(item.name) != null && (
                  <Text style={styles.resultDistance}>
                    {t('orderEntry.kmAway', { km: kmTo(item.name) })}
                  </Text>
                )}
              </TouchableOpacity>
            );
          }
          if (item.type === 'place') {
            return (
              <TouchableOpacity
                style={styles.resultItem}
                onPress={() => handleSelectPlace(item.place)}
                activeOpacity={0.7}
              >
                <View style={styles.resultIconWrap}>
                  <Icon
                    name={
                      item.place.group === 'place'
                        ? 'target'
                        : item.place.group === 'town'
                        ? 'city'
                        : 'district'
                    }
                    size={18}
                    color={colors.textSecondary}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.resultTitle}>{item.place.name}</Text>
                  <Text style={styles.resultSub}>
                    {item.place.group === 'district'
                      ? t('routeSelect.groupDistrict')
                      : item.place.group === 'town'
                      ? t('routeSelect.groupTown')
                      : item.place.group === 'mahalla'
                      ? t('routeSelect.groupMahalla')
                      : t('routeSelect.groupPlace')}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          }
          // suggest
          return (
            <TouchableOpacity
              style={styles.resultItem}
              onPress={() => handleSelectAddress(`${item.item.title}${item.item.subtitle ? `, ${item.item.subtitle}` : ''}`)}
              activeOpacity={0.7}
            >
              <View style={styles.resultIconWrap}>
                <Icon
                  name={getSuggestIcon(item.item.subtitle)}
                  size={18}
                  color={colors.textSecondary}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.resultTitle}>
                  <Text style={styles.resultHighlight}>
                    {highlightMatch(item.item.title, search, colors)}
                  </Text>
                </Text>
                {!!item.item.subtitle && (
                  <Text style={styles.resultSub} numberOfLines={2}>{item.item.subtitle}</Text>
                )}
              </View>
              {item.item.distance && (
                <Text style={styles.resultDistance}>{item.item.distance}</Text>
              )}
            </TouchableOpacity>
          );
        }}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
      />
    </SafeAreaView>
  );
}

/** Highlight matching text portion */
function highlightMatch(text: string, query: string, colors: ThemeColors): React.ReactNode {
  if (!query || query.length < 2) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <Text style={{ color: colors.primary, fontWeight: '700' }}>
        {text.slice(idx, idx + query.length)}
      </Text>
      {text.slice(idx + query.length)}
    </>
  );
}

/** Enhanced suggest that returns structured results with title/subtitle and accurate distance */
async function suggestAddressRich(
  query: string,
  origin: Coords | null,
  units: { km: string; m: string }
): Promise<{ title: string; subtitle: string; distance?: string }[]> {
  if (query.trim().length < 2) return [];

  const SUGGEST_KEY =
    process.env.EXPO_PUBLIC_YANDEX_SUGGEST_KEY ||
    (Constants.expoConfig?.extra as any)?.yandexSuggestKey ||
    '';
  const SDK_API_KEY =
    process.env.EXPO_PUBLIC_YANDEX_SDK_API_KEY ||
    (Constants.expoConfig?.extra as any)?.yandexSdkApiKey ||
    '';

  // When we know the user's real origin (pickup pin / city / GPS), pass both `ll` and
  // `ull` set to that origin with a wide span covering all of Surxondaryo so Yandex
  // computes distance from the actual starting point rather than a hardcoded midpoint.
  // When no origin is known, omit distance altogether instead of showing a misleading km.
  const locationParams = origin
    ? `&ll=${origin.lon},${origin.lat}&ull=${origin.lon},${origin.lat}&spn=2.6,2.6`
    : `&ll=67.6,37.9&spn=1.8,1.6`;

  const keys = Array.from(new Set([SUGGEST_KEY, SDK_API_KEY].filter(Boolean)));
  for (const key of keys) {
    try {
      const url =
        `https://suggest-maps.yandex.ru/v1/suggest?apikey=${encodeURIComponent(key)}` +
        `&text=${encodeURIComponent(query)}&lang=${suggestLang()}&results=7` +
        locationParams;
      const resp = await fetch(url);
      if (resp.ok) {
        const data = await resp.json();
        const results = data?.results || [];
        if (results.length > 0) {
          return results.map((r: any) => {
            let distance: string | undefined;
            if (origin) {
              const meters = r.distance?.value;
              if (typeof meters === 'number' && Number.isFinite(meters) && meters >= 0) {
                distance = formatDistance(meters, units);
              } else if (r.distance?.text) {
                distance = r.distance.text;
              }
            }
            return {
              title: r.title?.text || '',
              subtitle: r.subtitle?.text || '',
              distance,
            };
          });
        }
      }
    } catch {}
  }

  // Fallback: use simple suggest
  try {
    const simple = await suggestAddress(query);
    return simple.map((s) => {
      const parts = s.split(',');
      return {
        title: parts[0]?.trim() || s,
        subtitle: parts.slice(1).join(',').trim(),
      };
    });
  } catch {
    return [];
  }
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  handleWrap: { alignItems: 'center', paddingVertical: spacing.sm },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
  },

  // Field card
  fieldCard: {
    marginHorizontal: spacing.lg,
    backgroundColor: colors.white,
    borderRadius: 20,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    shadowColor: '#1A1240',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 4,
  },
  fieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.md,
  },
  fieldRowActive: { backgroundColor: colors.primary50 },
  fieldIconTile: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  fieldCaption: { ...typography.caption, color: colors.textSecondary, marginBottom: 2 },
  fieldValue: { ...typography.bodyBold, color: colors.text, fontSize: 16 },
  fieldPlaceholder: { color: colors.textMuted, fontWeight: '400' },
  fieldInput: {
    ...typography.bodyBold,
    color: colors.text,
    fontSize: 16,
    padding: 0,
    margin: 0,
    minHeight: 24,
  },
  fieldDivider: { height: 1, backgroundColor: colors.divider, marginLeft: 60 },
  mapPill: {
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingVertical: 6,
    paddingHorizontal: 14,
    marginLeft: spacing.sm,
  },
  mapPillText: { ...typography.caption, color: colors.primary, fontWeight: '700' },

  // GPS
  // (GPS quick-location row removed)

  // Saved addresses
  savedSection: { marginHorizontal: spacing.lg, marginTop: spacing.sm },
  savedItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  savedIconTile: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  savedLabel: { ...typography.bodyBold, color: colors.text },
  savedSub: { ...typography.caption, color: colors.textSecondary, marginTop: 1 },

  // Loading
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  loadingText: { ...typography.caption, color: colors.textSecondary },

  // Section title
  sectionTitle: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
    textTransform: 'uppercase',
  },

  // Result items (unified for cities, places, suggests)
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  resultItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.white,
    paddingVertical: 14,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    marginBottom: spacing.sm,
  },
  resultIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.primary50,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },

  resultTitle: { ...typography.bodyBold, color: colors.text, fontSize: 15 },
  resultHighlight: { color: colors.text },
  resultSub: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  resultDistance: {
    ...typography.caption,
    color: colors.textSecondary,
    marginLeft: spacing.sm,
    minWidth: 50,
    textAlign: 'right',
  },
  // Spacing only: Icon takes its size and colour from props.
});
