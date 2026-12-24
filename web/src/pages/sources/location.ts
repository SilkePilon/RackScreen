// The place of the rack: read from two fields or from one that got both.

import type { Config } from "@/data/types"
import { numberIn } from "@/data/words"

export interface Spot {
  lat: number
  lon: number
}

/** "52.0907, 5.1214", as maps copy it. */
export function bothIn(text: string): Spot | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*°?\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*°?\s*$/.exec(text)
  if (!m || !m[1].includes(".") || !m[2].includes(".")) return null
  const spot = { lat: Number(m[1]), lon: Number(m[2]) }
  return Math.abs(spot.lat) <= 90 && Math.abs(spot.lon) <= 180 ? spot : null
}

export interface Read {
  spot: Spot | null
  lat?: string
  lon?: string
}

/** Both numbers, or what is wrong with each. */
export function readSpot(lat: string, lon: string): Read {
  const one = (text: string, max: number, what: string) => {
    if (text.trim() === "") return { error: `Fill in the ${what} too.` }
    const n = numberIn(text)
    if (n === null) return { error: "Fill in a number, such as 52.0907." }
    return Math.abs(n) > max ? { error: `A ${what} is from -${max} to ${max}.` } : { n }
  }
  const a = one(lat, 90, "latitude")
  const b = one(lon, 180, "longitude")
  if (a.n !== undefined && b.n !== undefined) return { spot: { lat: a.n, lon: b.n } }
  return { spot: null, lat: a.error, lon: b.error }
}

/** About 10 m: enough for the weather, and no more precise than it has to be. */
export const rounded = ({ latitude, longitude }: { latitude: number; longitude: number }): Spot => ({
  lat: Number(latitude.toFixed(4)),
  lon: Number(longitude.toFixed(4)),
})

/** The rain forecast is of Buienradar, for the Netherlands and Belgium. */
export const hasRain = ({ lat, lon }: Spot) => lat > 49.4 && lat < 53.7 && lon > 2.5 && lon < 7.3

/** The first location brings the sky along: weather, the ISS, and rain where there is a forecast. */
export function locate(spot: Spot, config: Config): Record<string, unknown> {
  const first = !config.weather.enabled && !config.rain.enabled && !config.iss.enabled
  return {
    "location.lat": spot.lat,
    "location.lon": spot.lon,
    ...(first && {
      "weather.enabled": true,
      "iss.enabled": true,
      ...(hasRain(spot) && { "rain.enabled": true }),
    }),
  }
}

export const mapLink = (spot: Spot | null) =>
  spot
    ? `https://www.openstreetmap.org/?mlat=${spot.lat}&mlon=${spot.lon}#map=12/${spot.lat}/${spot.lon}`
    : "https://www.openstreetmap.org/"
