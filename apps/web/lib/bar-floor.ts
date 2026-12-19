// Doc: docs/frontend.md
import { exponentOf, type CurrencyCode } from "@bida/core";

/**
 * The least balance that fills its half of a bar: about €5 in the group's
 * currency, so a debt of a few cents draws a sliver, not a full bar. Taken
 * once from the rate feed (2026-12-18) and rounded to a figure people say
 * (20 zł, $5, ¥1000); never fetched, since the bars draw offline and €5 only
 * has to be roughly €5. A code not listed (a made-up one, a fund code) gets
 * one whole unit.
 */
const ABOUT_FIVE_EUROS: Readonly<Record<string, number>> = {
  AED:20, AFN:500, ALL:500, AMD:2000, ANG:10, AOA:5000, ARS:10000, AUD:10,
  AWG:10, AZN:10, BAM:10, BBD:10, BDT:500, BGN:10, BHD:2, BIF:20000, BMD:5,
  BND:5, BOB:50, BRL:20, BSD:5, BTN:500, BWP:100, BYN:20, BZD:10, CAD:10,
  CDF:10000, CHF:5, CLP:5000, CNY:50, COP:20000, CRC:2000, CUC:5, CUP:100,
  CVE:500, CZK:100, DJF:1000, DKK:50, DOP:500, DZD:1000, EGP:200, ERN:100,
  ETB:1000, EUR:5, FJD:10, FKP:5, GBP:5, GEL:10, GHS:50, GIP:5, GMD:500,
  GNF:50000, GTQ:50, GYD:1000, HKD:50, HNL:200, HRK:50, HTG:500, HUF:2000,
  IDR:100000, ILS:20, INR:500, IQD:10000, IRR:10000000, ISK:500, JMD:1000,
  JOD:5, JPY:1000, KES:500, KGS:500, KHR:20000, KMF:2000, KPW:5000, KRW:10000,
  KWD:2, KYD:5, KZT:2000, LAK:100000, LBP:500000, LKR:2000, LRD:1000, LSL:100,
  LYD:50, MAD:50, MDL:100, MGA:20000, MKD:200, MMK:10000, MNT:20000, MOP:50,
  MRU:200, MUR:200, MVR:100, MWK:10000, MXN:100, MYR:20, MZN:500, NAD:100,
  NGN:10000, NIO:200, NOK:50, NPR:1000, NZD:10, OMR:2, PAB:5, PEN:20, PGK:20,
  PHP:500, PKR:2000, PLN:20, PYG:50000, QAR:20, RON:20, RSD:500, RUB:500,
  RWF:10000, SAR:20, SBD:50, SCR:100, SDG:5000, SEK:50, SGD:5, SHP:5, SLE:100,
  SLL:100000, SOS:2000, SRD:200, SSP:50000, STN:100, SVC:50, SYP:50000,
  SZL:100, THB:200, TJS:50, TMT:20, TND:20, TOP:10, TRY:200, TTD:50, TWD:200,
  TZS:20000, UAH:200, UGX:20000, USD:5, UYU:200, UZS:50000, VES:5000,
  VND:100000, VUV:500, WST:20, XAF:5000, XCD:20, XCG:10, XDR:5, XOF:5000,
  XPF:500, YER:1000, ZAR:100, ZMW:100, ZWL:2000,
};

/** That floor in the currency's minor units. */
export function barFloorMinor(currency: CurrencyCode): number {
  const whole = ABOUT_FIVE_EUROS[currency] ?? 1;
  return Math.round(whole * 10 ** exponentOf(currency));
}
