// Time zones south of the equator, where the globe opens further south.
const SOUTHERN_ZONES =
  /^(Australia|Antarctica|America\/(Argentina|Sao_Paulo|Bahia|Fortaleza|Recife|Maceio|Belem|Araguaina|Campo_Grande|Cuiaba|Manaus|Porto_Velho|Rio_Branco|Noronha|Asuncion|Montevideo|Santiago|Punta_Arenas|La_Paz|Lima|Buenos_Aires)|Africa\/(Johannesburg|Maputo|Harare|Lusaka|Windhoek|Gaborone|Luanda|Lubumbashi|Blantyre|Maseru|Mbabane|Dar_es_Salaam)|Indian\/(Antananarivo|Mauritius|Reunion|Mayotte|Comoro)|Asia\/(Jakarta|Makassar|Jayapura|Dili)|Pacific\/(Auckland|Chatham|Fiji|Tongatapu|Apia|Noumea|Port_Moresby|Guadalcanal|Efate|Tahiti))/;

/**
 * Roughly where the visitor is, from their device's time zone, so that nothing
 * is asked of them or of the server: the longitude its standard time is set by,
 * and the side of the equator.
 */
export function visitorPlace(): [number, number] {
  const year = new Date().getFullYear();
  // Summer time puts a clock an hour ahead: the smaller lead is the standard one.
  const minutes = Math.max(new Date(year, 0, 1).getTimezoneOffset(), new Date(year, 6, 1).getTimezoneOffset());
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  return [-minutes / 4, SOUTHERN_ZONES.test(zone) ? -20 : 30];
}
