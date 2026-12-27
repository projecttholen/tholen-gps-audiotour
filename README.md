# Tholen GPS-audiotour

De actieve website staat op GitHub Pages: https://projecttholen.github.io/tholen-gps-audiotour/

## Huidige versie
- 28 talen; Fries is niet opgenomen.
- 20 haltes per taal.
- 560 tekstbestanden en 560 MP3-bestanden.
- De canonieke teksten staan in `teksten-data_28_talen_FINAL.js`; de losse teksten staan in `teksten/<taalcode>/`.
- De audio staat in `audio/<taalcode>/`.
- De goedgekeurde GPS-route is 2,181 km, met 204 trackpunten en 20 waypoints.
- `route-map-data.js` en `Gps_Audio_Stadswandeling_.gpx` gebruiken dezelfde route.

## GPS en audio
- Automatische audio volgt de volgorde van de 20 haltes.
- De automatische startafstand is 25 meter; GPS-nauwkeurigheid moet maximaal 100 meter zijn.
- Handmatig afspelen per halte blijft beschikbaar.
- Automatisch afspelen is op een echte telefoon nog apart te testen.

## Publicatie en statistieken
GitHub Actions controleert de taalbestanden en publiceert de website. Reviews en beoordelingen gebruiken Google Apps Script; `public-reviews.json` dient als openbare reservekopie.

Plaats geen wachtwoorden, dashboardcodes of API-tokens in deze openbare repository.
