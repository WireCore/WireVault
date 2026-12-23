# Generates the 1Password (.1pux) and KeePass (KDBX 4) import fixtures with independent
# tools (pykeepass for KDBX, Python's zipfile for 1PUX). Run in a throwaway container:
#   docker run --rm -v "$PWD":/w -w /w python:3.12-slim sh -c \
#     'pip install -q pykeepass==4.2.0 && python scripts/vectors/import-fixtures.py'
# Writes crates/core/tests/fixtures/import/{onepux.1pux,kdbx4-*.kdbx,kdbx4-keyfile-*}.
# Seeds are random, so every run gives new bytes with the same content.
# KDBX password: "correct horse"; the KDF costs are tiny so the tests stay fast.
import hashlib
import json
import zipfile
from datetime import datetime, timezone

from pykeepass import PyKeePass, create_database
from pykeepass.kdbx_parsing.kdbx4 import kdf_uuids

OUT = 'crates/core/tests/fixtures/import'
PASSWORD = 'correct horse'
SSH_KEY = open('crates/core/tests/fixtures/ssh/openssh_ed25519').read()


def onepux():
    def field(title, value, fid=None):
        return {'title': title, 'id': fid or title.lower(), 'value': value}

    def item(uuid, category, title, details, overview=None, fav=0, state='active'):
        return {
            'uuid': uuid,
            'favIndex': fav,
            'createdAt': 1704164645,  # 2024-01-02T03:04:05Z
            'updatedAt': 1704164645,
            'state': state,
            'categoryUuid': category,
            'details': {'loginFields': [], 'notesPlain': '', 'sections': [], 'passwordHistory': [], **details},
            'overview': {'title': title, 'subtitle': '', 'url': '', 'urls': [], 'tags': [], **(overview or {})},
        }

    personal = [
        item('login1', '001', 'GitLab', {
            'loginFields': [
                {'value': 'alice', 'id': '', 'name': 'username', 'fieldType': 'T', 'designation': 'username'},
                {'value': 'hunter2', 'id': '', 'name': 'password', 'fieldType': 'P', 'designation': 'password'},
                {'value': 'acme', 'id': '', 'name': 'team', 'fieldType': 'T'},
            ],
            'notesPlain': 'line one\nline two',
            'sections': [
                {'title': '', 'name': 'otp', 'fields': [
                    field('one-time password', {'totp': 'otpauth://totp/GitLab:alice?secret=JBSWY3DPEHPK3PXP'}, 'TOTP_1'),
                ]},
                {'title': 'Recovery', 'name': 'rec', 'fields': [
                    field('recovery code', {'concealed': 'abcd-efgh'}),
                    field('backup mail', {'email': {'email_address': 'alice@example.com', 'provider': None}}),
                    field('since', {'date': 1704067200}),
                    field('report', {'file': {'fileName': 'report.txt', 'documentId': 'doc2', 'decryptedSize': 12}}),
                ]},
            ],
            'passwordHistory': [{'value': 'old-pass', 'time': 1700000000}],
        }, {
            'url': 'https://gitlab.com',
            'urls': [{'label': '', 'url': 'https://gitlab.com'}, {'label': 'alt', 'url': 'https://gitlab.example.com'}],
            'tags': ['dev', 'work'],
        }, fav=1),
        item('login2', '001', 'Passkey site', {
            'loginFields': [{'value': 'bob', 'id': '', 'name': 'username', 'fieldType': 'T', 'designation': 'username'}],
            'passkey': {'credentialId': 'AAAA', 'rpId': 'example.com', 'userHandle': 'BBBB'},
        }, {'url': 'https://example.com'}),
        item('card1', '002', 'Visa', {'sections': [{'title': '', 'name': 's', 'fields': [
            field('cardholder name', {'string': 'Alice Doe'}, 'cardholder'),
            field('type', {'creditCardType': 'visa'}, 'type'),
            field('number', {'creditCardNumber': '4111111111111111'}, 'ccnum'),
            field('verification number', {'concealed': '123'}, 'cvv'),
            field('expiry date', {'monthYear': 202812}, 'expiry'),
            field('PIN', {'concealed': '4321'}, 'pin'),
        ]}]}),
        item('note1', '003', 'Secret note', {'notesPlain': 'just text'}),
        item('ident1', '004', 'Me', {'sections': [{'title': 'Identification', 'name': 'name', 'fields': [
            field('first name', {'string': 'Alice'}, 'firstname'),
            field('last name', {'string': 'Doe'}, 'lastname'),
            field('birth date', {'date': 631152000}, 'birthdate'),
            field('company', {'string': 'ACME'}, 'company'),
        ]}, {'title': 'Address', 'name': 'address', 'fields': [
            field('address', {'address': {'street': 'Main St 1', 'city': 'Berlin', 'country': 'de', 'zip': '10115', 'state': 'BE'}}, 'address'),
            field('default phone', {'phone': '+49 30 123'}, 'defphone'),
            field('email', {'email': {'email_address': 'alice@example.com', 'provider': None}}, 'email'),
        ]}]}),
        item('pw1', '005', 'Router admin', {'password': 'pw-only'}),
        item('doc1', '006', 'Passport scan', {
            'documentAttributes': {'fileName': 'scan.txt', 'documentId': 'doc1', 'decryptedSize': 11},
        }),
    ]
    work = [
        item('lic1', '100', 'Editor Pro', {'sections': [{'title': '', 'name': 's', 'fields': [
            field('license key', {'string': 'KEY-123'}, 'reg_code'),
            field('licensed to', {'string': 'Alice Doe'}, 'reg_name'),
            field('version', {'string': '7'}, 'product_version'),
        ]}]}),
        item('db1', '102', 'Prod DB', {'sections': [{'title': '', 'name': 's', 'fields': [
            field('type', {'menu': 'postgresql'}, 'database_type'),
            field('server', {'string': 'db.example.com'}, 'hostname'),
            field('port', {'string': '5432'}, 'port'),
            field('database', {'string': 'app'}, 'database'),
            field('username', {'string': 'app'}, 'username'),
            field('password', {'concealed': 'dbpass'}, 'password'),
        ]}]}),
        item('wifi1', '109', 'Home WiFi', {'sections': [{'title': '', 'name': 's', 'fields': [
            field('network name', {'string': 'HomeNet'}, 'network_name'),
            field('wireless network password', {'concealed': 'wifipass'}, 'wireless_password'),
            field('wireless security', {'menu': 'wpa2p'}, 'wireless_security'),
        ]}]}),
        item('srv1', '110', 'Web server', {'sections': [{'title': '', 'name': 's', 'fields': [
            field('URL', {'string': 'web.example.com'}, 'url'),
            field('username', {'string': 'root'}, 'username'),
            field('password', {'concealed': 'srvpass'}, 'password'),
        ]}]}),
        item('api1', '112', 'Stripe', {'sections': [{'title': '', 'name': 's', 'fields': [
            field('username', {'string': 'acct'}, 'username'),
            field('credential', {'concealed': 'sk_test_1'}, 'credential'),
            field('hostname', {'string': 'https://api.stripe.com'}, 'hostname'),
            field('expires', {'date': 1893456000}, 'expires'),
        ]}]}),
        item('ssh1', '114', 'Deploy key', {'sections': [{'title': '', 'name': 's', 'fields': [
            field('private key', {'sshKey': {'privateKey': SSH_KEY, 'metadata': {}}}, 'private_key'),
        ]}]}),
        item('arch1', '003', 'Archived note', {'notesPlain': 'old'}, state='archived'),
        item('bank1', '101', 'Bank', {'sections': [{'title': '', 'name': 's', 'fields': [
            field('bank name', {'string': 'Example Bank'}, 'bankName'),
            field('IBAN', {'string': 'DE00 0000'}, 'iban'),
        ]}]}),
    ]
    data = {'accounts': [{
        'attrs': {'accountName': 'Alice', 'name': 'Alice', 'email': 'alice@example.com', 'uuid': 'acc1', 'domain': 'https://my.1password.com/'},
        'vaults': [
            {'attrs': {'uuid': 'v1', 'name': 'Personal', 'desc': '', 'type': 'P'}, 'items': personal},
            {'attrs': {'uuid': 'v2', 'name': 'Work', 'desc': '', 'type': 'U'}, 'items': work},
        ],
    }]}
    with zipfile.ZipFile(f'{OUT}/onepux.1pux', 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('export.attributes', json.dumps({'version': 3, 'description': '1Password Unencrypted Export', 'createdAt': 1704164645}))
        z.writestr('export.data', json.dumps(data, indent=1))
        z.writestr('files/doc1__scan.txt', b'scan-bytes!')
        z.writestr('files/doc2__report.txt', b'report bytes')


def kdbx(name, cipher, kdf, keyfile=None, password=PASSWORD, compress=True, argon_version=0x13):
    path = f'{OUT}/{name}'
    kp = create_database(path, password=password, keyfile=keyfile)
    h = kp.kdbx.header.value.dynamic_header
    h.cipher_id.data = cipher
    h.compression_flags.data.compression = compress
    params = h.kdf_parameters.data.dict
    if kdf == 'aeskdf':
        r = params['I']  # reuse a UInt64 item as the rounds, now the last one
        r.key, r.value, r.next_byte = 'R', 1000, 0
        for k in ['I', 'M', 'P', 'V']:
            del params[k]
        params['R'] = r
    else:
        params['M'].value = 1024 * 1024
        params['I'].value = 2
        params['P'].value = 2
        params['V'].value = argon_version
    params['$UUID'].value = kdf_uuids[kdf]

    work = kp.add_group(kp.root_group, 'Work')
    servers = kp.add_group(work, 'Servers')
    kp.add_entry(kp.root_group, 'Root login', 'root', 'rootpass', url='https://root.example.com')
    e = kp.add_entry(work, 'GitLab', 'alice', 'old-pass', url='https://gitlab.com',
                     notes='line one\nline two', tags=['dev', 'work'],
                     otp='otpauth://totp/GitLab:alice?secret=JBSWY3DPEHPK3PXP')
    e.set_custom_property('Recovery code', 'abcd-efgh', protect=True)
    e.set_custom_property('Department', 'R&D <ops>')
    e.add_attachment(kp.add_binary(b'readme bytes'), 'readme.txt')
    # The history entry holds protected values before the current ones: the inner
    # stream must be read in document order.
    e.save_history()
    e.password = 'hunter2'
    e.ctime = datetime(2024, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
    kp.add_entry(servers, 'db01', 'dbadmin', 'dbpass')
    pk = kp.add_entry(kp.root_group, 'Passkey site', 'bob', '')
    for k, v in [('KPEX_PASSKEY_USERNAME', 'bob'), ('KPEX_PASSKEY_RELYING_PARTY', 'example.com'),
                 ('KPEX_PASSKEY_CREDENTIAL_ID', 'AAAA'), ('KPEX_PASSKEY_USER_HANDLE', 'BBBB')]:
        pk.set_custom_property(k, v)
    pk.set_custom_property('KPEX_PASSKEY_PRIVATE_KEY_PEM', '-----BEGIN PRIVATE KEY-----', protect=True)
    kp.add_entry(kp.root_group, 'Only a note', '', '', notes='just text')
    kp.trash_entry(kp.add_entry(kp.root_group, 'Old account', 'old', 'oldpass'))
    kp.save()
    # Read back with pykeepass to prove the fixture is valid.
    check = PyKeePass(path, password=password, keyfile=keyfile)
    assert check.find_entries(title='GitLab', first=True).password == 'hunter2'


def main():
    onepux()
    v2 = f'{OUT}/kdbx4-keyfile-v2.keyx'
    data = bytes(range(32))
    digest = hashlib.sha256(data).hexdigest()[:8].upper()
    hexdata = data.hex().upper()
    groups = ' '.join(hexdata[i:i + 8] for i in range(0, 64, 8))
    with open(v2, 'w', newline='\n') as f:
        f.write(f'<?xml version="1.0" encoding="utf-8"?>\n<KeyFile>\n\t<Meta>\n\t\t<Version>2.0</Version>\n\t</Meta>\n'
                f'\t<Key>\n\t\t<Data Hash="{digest}">\n\t\t\t{groups}\n\t\t</Data>\n\t</Key>\n</KeyFile>\n')
    other = f'{OUT}/kdbx4-keyfile-other.key'
    with open(other, 'wb') as f:
        f.write(b'any file at all can be a key file\n')
    kdbx('kdbx4-aes-argon2d.kdbx', 'aes256', 'argon2')
    kdbx('kdbx4-chacha20-argon2id-keyfile.kdbx', 'chacha20', 'argon2id', keyfile=v2, compress=False)
    kdbx('kdbx4-aes-aeskdf-keyfile-only.kdbx', 'aes256', 'aeskdf', keyfile=other, password=None)
    # A 32-byte key file is used as is, 64 hex digits are decoded.
    raw = f'{OUT}/kdbx4-keyfile-32.key'
    with open(raw, 'wb') as f:
        f.write(bytes(range(200, 232)))
    hexfile = f'{OUT}/kdbx4-keyfile-hex.key'
    with open(hexfile, 'w', newline='') as f:
        f.write('0123456789abcdef' * 4)
    kdbx('kdbx4-aes-argon2d-v10-keyfile-32.kdbx', 'aes256', 'argon2', keyfile=raw, argon_version=0x10)
    kdbx('kdbx4-chacha20-argon2id-keyfile-hex.kdbx', 'chacha20', 'argon2id', keyfile=hexfile)


main()
