import datetime
import gzip
import json
import os
import smtplib
import ssl
import urllib.request
from email.message import EmailMessage

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC = b"ETBK1"
PART_SIZE = 13 * 1024 * 1024


def protect(payload, password):
    if len(password) < 12:
        raise ValueError("Backup password is too short")

    salt = os.urandom(16)
    nonce = os.urandom(12)

    key = PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        iterations=600000
    ).derive(password.encode())

    plain = gzip.compress(
        json.dumps(
            payload,
            ensure_ascii=False
        ).encode()
    )

    return (
        MAGIC + salt + nonce +
        AESGCM(key).encrypt(nonce, plain, MAGIC)
    )


def request_json(url, key, access=None, data=None):
    headers = {
        "apikey": key,
        "Content-Type": "application/json",
        "Accept": "application/json"
    }

    if access:
        headers["Authorization"] = "Bearer " + access

    req = urllib.request.Request(
        url,
        data=json.dumps(data).encode() if data is not None else None,
        headers=headers
    )

    with urllib.request.urlopen(req, timeout=100) as response:
        return json.load(response)


def main():
    base = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_PUBLIC_KEY"]

    auth = request_json(
        base + "/auth/v1/token?grant_type=password",
        key,
        data={
            "email": os.environ["SHOP_EMAIL"],
            "password": os.environ["SHOP_PASSWORD"]
        }
    )

    rows = request_json(
        base + "/rest/v1/easytechno_state?id=eq.1&select=revision,updated_at,payload",
        key,
        access=auth["access_token"]
    )

    if len(rows) != 1:
        raise RuntimeError("Shared backup data not found")

    row = rows[0]

    encrypted = protect(
        row["payload"],
        os.environ["BACKUP_PASSWORD"]
    )

    parts = [
        encrypted[i:i + PART_SIZE]
        for i in range(0, len(encrypted), PART_SIZE)
    ]

    stamp = datetime.datetime.now(
        datetime.timezone.utc
    ).strftime("%Y%m%dT%H%M%SZ")

    filename = f"EasyTechno-{stamp}.etbackup"

    with smtplib.SMTP_SSL(
        "smtp.gmail.com",
        465,
        context=ssl.create_default_context()
    ) as smtp:

        smtp.login(
            os.environ["GMAIL_ADDRESS"],
            os.environ["GMAIL_APP_PASSWORD"].replace(" ", "")
        )

        for i, part in enumerate(parts, 1):
            msg = EmailMessage()
            msg["From"] = os.environ["GMAIL_ADDRESS"]
            msg["To"] = os.environ["BACKUP_RECIPIENT"]
            msg["Subject"] = (
                f"EasyTechno Daily Backup {stamp} "
                f"({i}/{len(parts)})"
            )

            msg.set_content(
                "Encrypted daily backup of EasyTechno.\n"
                f"Revision: {row['revision']}\n"
                f"Last sync: {row['updated_at']}\n"
                f"Part: {i}/{len(parts)}"
            )

            name = filename if len(parts) == 1 else (
                f"{filename}.part{i:02d}"
            )

            msg.add_attachment(
                part,
                maintype="application",
                subtype="octet-stream",
                filename=name
            )

            smtp.send_message(msg)

    print("Encrypted backup sent successfully")


if __name__ == "__main__":
    main()
