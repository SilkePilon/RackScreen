// The 40 pins of a Raspberry Pi, as they are on the board: odd ones in the one
// row, even ones in the other. A number is a GPIO; the rest has a fixed job.

export const HEADER: (number | "3V3" | "5V" | "GND")[] = [
  "3V3", "5V", 2, "5V", 3, "GND", 4, 14, "GND", 15,
  17, 18, 27, "GND", 22, 23, "3V3", 24, 10, "GND",
  9, 25, 11, 8, "GND", 7, 0, 1, 5, "GND",
  6, 12, 13, "GND", 19, 16, 26, 20, "GND", 21,
] // prettier-ignore

/** The place on the board of a GPIO, from 1; null when it is not on the header. */
export const boardPin = (gpio: number): number | null => HEADER.indexOf(gpio) + 1 || null
