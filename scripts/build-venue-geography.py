#!/usr/bin/env python3
"""Build the offline catalogue from GeoNames country ZIP dumps in a local directory."""

import argparse
import collections
import gzip
import hashlib
import pathlib
import unicodedata
import zipfile

COUNTRIES = ('RU', 'KZ', 'BY', 'AM', 'GE', 'UZ', 'AE', 'TR')
# Single national zones, including historical IANA variants for Uzbekistan.
NATIONAL_ZONES = {
    'BY': 'Europe/Minsk', 'AM': 'Asia/Yerevan', 'GE': 'Asia/Tbilisi',
    'AE': 'Asia/Dubai', 'TR': 'Europe/Istanbul', 'UZ': 'Asia/Tashkent',
    'KZ': 'Asia/Almaty',
}
POPULATED = {'PPLC', 'PPLA', 'PPLA2', 'PPLA3', 'PPLA4', 'PPL', 'PPLL'}
# The country dump still carries an early population count for this city.
VERIFIED_RUSSIAN_CITIES = {'11280178'}  # Innopolis
# Russian 107-FZ art. 5 and IANA tzdb europe. Keys are GeoNames admin2 or place IDs.
SAKHA_DISTRICT_ZONES = {
    '2013462': 'Asia/Vladivostok',  # Verkhoyansky
    '2013847': 'Asia/Vladivostok',  # Ust-Yansky
    '12640145': 'Asia/Vladivostok',
    '2122308': 'Asia/Ust-Nera',  # Oymyakonsky
    '2015174': 'Asia/Khandyga',  # Tomponsky, UTC+9
    '12640137': 'Asia/Yakutsk',  # Ust-Maysky, UTC+9
    '2127365': 'Asia/Srednekolymsk',  # Abyysky
    '2127257': 'Asia/Srednekolymsk',  # Allaikhovsky
    '12640140': 'Asia/Srednekolymsk',
    '2119872': 'Asia/Srednekolymsk',  # Verkhnekolymsky
    '2123220': 'Asia/Srednekolymsk',  # Momsky
    '12640202': 'Asia/Srednekolymsk',  # Nizhnekolymsky
    '2121024': 'Asia/Srednekolymsk',  # Srednekolymsky
}
SAKHA_PLACE_ZONES = {
    '2013465': 'Asia/Vladivostok',  # Verkhoyansk
    '2013918': 'Asia/Yakutsk',  # Ust-Maya
    '2013921': 'Asia/Vladivostok',  # Ust-Kuyga
    '2016305': 'Asia/Yakutsk',  # Solnechnyy, Ust-Maysky
    '2019184': 'Asia/Vladivostok',  # Nizhneyansk
    '2122311': 'Asia/Ust-Nera',  # Oymyakon
    '2126123': 'Asia/Srednekolymsk',  # Chokurdakh
    '2126199': 'Asia/Srednekolymsk',  # Chersky
    '2127047': 'Asia/Ust-Nera',  # Artyk
    '6930488': 'Asia/Khandyga',  # Nezhdaninskoye
}


def key(value):
    value = unicodedata.normalize('NFKC', value).lower().replace('ё', 'е')
    return ' '.join(''.join(c if c.isalpha() or c.isdecimal() else ' ' for c in value).split())


def names(row, country):
    scripts = {'CYRILLIC', {'AM': 'ARMENIAN', 'GE': 'GEORGIAN', 'AE': 'ARABIC'}.get(country, '')}
    return {name for name in row[1:3] + row[3].split(',')
            if name and (name in row[1:3] or
                         any(unicodedata.name(c, '').split(' ', 1)[0] in scripts - {''} for c in name))}


def current_russian_names(source, ids):
    result = collections.defaultdict(list)
    archive = source / 'RU-alternates.zip'
    with zipfile.ZipFile(archive) as dump, dump.open('RU.txt') as file:
        for line in file:
            fields = line.decode('utf-8').rstrip('\r\n').split('\t')
            if fields[1] in ids and fields[2] == 'ru' and not any(fields[7:10]):
                result[fields[1]].append((fields[3], fields[4] == '1'))
    print(archive.name, hashlib.sha256(archive.read_bytes()).hexdigest())
    return result


def russian_zone(row, zone_votes, districts):
    region = row[10]
    if region != '63':
        return zone_votes[region].most_common(1)[0][0]
    administrative_zone = SAKHA_DISTRICT_ZONES.get(row[11])
    if administrative_zone:
        return administrative_zone
    if row[11] in districts:
        return 'Asia/Yakutsk'
    # GeoNames omits district membership for some settlements. Leave out places
    # in the eastern zones unless their administrative membership was verified.
    return SAKHA_PLACE_ZONES.get(row[0], 'Asia/Yakutsk' if row[17] == 'Asia/Yakutsk' else None)


def write_gzip(target, lines):
    with target.open('wb') as output, gzip.GzipFile(filename='', fileobj=output, mode='wb', mtime=0) as compressed:
        compressed.write(('\n'.join(lines) + '\n').encode('utf-8'))


def build(source, target, country):
    archive = source / f'{country}.zip'
    with zipfile.ZipFile(archive) as dump, dump.open(f'{country}.txt') as file:
        rows = [row for line in file if len(row := line.decode('utf-8').rstrip('\r\n').split('\t')) == 19
                and row[8] == country]
    regions = {row[10]: row for row in rows if row[7] == 'ADM1'}
    districts = {row[11] for row in rows if row[7] == 'ADM2' and row[10] == '63'}
    russian_names = current_russian_names(source, {row[0] for row in rows}) if country == 'RU' else {}
    zone_votes = collections.defaultdict(collections.Counter)
    for row in rows:
        if row[7] in POPULATED and row[17]:
            zone_votes[row[10]][row[17]] += 1

    records = set()
    places = 0
    for row in rows:
        if row[7] not in POPULATED:
            continue
        if row[7] in {'PPL', 'PPLL'} and int(row[14]) < 500 and row[0] not in VERIFIED_RUSSIAN_CITIES:
            continue
        region = row[10]
        if country == 'RU':
            if region not in regions or not zone_votes[region]:
                continue
            zone = russian_zone(row, zone_votes, districts)
            if zone is None:
                continue
        else:
            zone = NATIONAL_ZONES[country]
            if country in {'KZ', 'UZ'} and region in regions and zone_votes[region]:
                candidate = zone_votes[region].most_common(1)[0][0]
                if candidate in ({
                    'Asia/Almaty', 'Asia/Aqtau', 'Asia/Aqtobe', 'Asia/Atyrau',
                    'Asia/Oral', 'Asia/Qostanay', 'Asia/Qyzylorda',
                } if country == 'KZ' else {'Asia/Tashkent', 'Asia/Samarkand'}):
                    zone = candidate
        locale_names = russian_names.get(row[0])
        aliases = {*row[1:3], *(name for name, _ in locale_names)} if locale_names else names(row, country)
        aliases = {key(name) for name in aliases}
        for alias in sorted(aliases - {''}):
            records.add(f'{alias}\t{region}\t{zone}')
        places += 1

    write_gzip(target / f'{country}.tsv.gz', sorted(records))
    region_lines = []
    for code, row in sorted(regions.items()):
        aliases = names(row, country)
        locale_names = russian_names.get(row[0], [])
        label = min(locale_names, key=lambda item: (not item[1], -len(item[0]), item[0]))[0] if locale_names else row[1]
        for word in ('Область', 'Край', 'Округ'):
            label = label.replace(f' {word}', f' {word.lower()}')
        aliases.update({code, label})
        region_lines.append('\t'.join([country, code, label, *sorted({key(name) for name in aliases} - {''})]))
    print(country, places, len(records), hashlib.sha256(archive.read_bytes()).hexdigest())
    return region_lines


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=pathlib.Path, help='directory containing the eight GeoNames ZIP files')
    parser.add_argument('target', type=pathlib.Path)
    args = parser.parse_args()
    args.target.mkdir(parents=True, exist_ok=True)
    regions = []
    for country in COUNTRIES:
        regions.extend(build(args.source, args.target, country))
    write_gzip(args.target / 'regions.tsv.gz', regions)


if __name__ == '__main__':
    main()
