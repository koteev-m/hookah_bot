# Venue geography data

The bundled catalogue uses GeoNames country extracts and Russian alternate names from the
28 November 2026 snapshot. GeoNames contributors provide the source data under CC BY 4.0.
The project filters populated places, normalizes names, groups aliases for lookup and assigns
IANA zones using country and administrative membership. [GeoNames downloads](https://www.geonames.org/export) · [Export format](https://download.geonames.org/export/dump/readme.txt) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

Coverage includes administrative seats and settlements with a reported population of at least
500 in the included GeoNames feature classes. Entries with insufficient geography for a reliable
Russian assignment are omitted. Counts are source settlements after filtering, before collapsing
identical lookup keys. Innopolis is included using the official municipal population estimate
because the GeoNames row still has an old figure. [Innopolis municipal forecast](https://verhniy-uslon.tatarstan.ru/normativno-pravovie-akti.htm?pub_id=4377292)

| Country | Settlements | Source SHA-256 |
| --- | ---: | --- |
| RU | 5,173 | `a7866e2e67ea411a0942acad446cc755e3a4e282d15da719b2b3a494cde7d7b6` |
| KZ | 350 | `7c708fc0a3deaf6ac6e497d3a7b2dbe5988a4db5a0e7e62e7826de7feaeaf388` |
| BY | 321 | `07dd0e058a57b2a34d1db7af366121ca61c2887a9e8cb496ee47100b6f99187d` |
| AM | 613 | `0d1cab440060e3eb21835cafae69cfdc609a8cf2d7ad6b4060b6b2cb4eb72878` |
| GE | 224 | `a7116c6e1ec71da7707caf0f26857a89152b57c3f526f377d9a6de9e880ac908` |
| UZ | 218 | `ea76f397f83872c823357b08f3847025523971de97a42177bb30e2775b4460c6` |
| AE | 51 | `8008525c920ec6c18fc7f0b4285066fa74bd9ec2bb861ae098111145481ca9eb` |
| TR | 4,083 | `2232d6328fba31eaf1b60f5429b0af6052cee2dd57a76601769c2d3f2137b767` |

Extracts are named `<ISO country code>.zip`. Save the Russian alternate-name file as
`RU-alternates.zip` alongside the country extracts. Its SHA-256 is
`5b986791b94dbae6ee01fd12f9c154658a28edc3b754e0d2f05f964cfd547ae7`.
[Country archives](https://download.geonames.org/export/dump/) · [Russian alternate names](https://download.geonames.org/export/dump/alternatenames/RU.zip)

Rebuild from the project root with
`python3 scripts/build-venue-geography.py <local-archives> backend/app/src/main/resources/venue-geography`.
The script produces deterministic gzip resources from the same inputs. Review coverage,
same-name matches and region/zone assignments when refreshing a snapshot.

Sakha district corrections follow the statutory district-to-offset assignments and the IANA
zone definitions. Kazakhstan requires runtime time-zone data at least as recent as tzdb 2024a.
[Russian time-zone assignments](https://www.consultant.ru/document/cons_doc_LAW_114656/b2707989c276b5a188e63bc41e7bcbcc18723de8/) · [IANA zone definitions](https://github.com/eggert/tz/blob/main/europe) · [IANA tzdb 2024a](https://www.iana.org/time-zones/releases/2024a)
