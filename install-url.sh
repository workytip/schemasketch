#!/bin/sh
# Makes the tool available at http://db-schema.test through nginx + PHP-FPM.
# Run once: sudo ./install-url.sh      Undo: sudo ./install-url.sh remove
set -eu
HOST=db-schema.test
DIR=$(cd "$(dirname "$0")" && pwd)
CONF=/etc/nginx/sites-available/db-schema
LINK=/etc/nginx/sites-enabled/db-schema
[ "$(id -u)" = 0 ] || { echo "Run with sudo: sudo $0"; exit 1; }

if [ "${1:-}" = remove ]; then
    rm -f "$LINK" "$CONF"
    sed -i "/^127\.0\.0\.1 $HOST\$/d" /etc/hosts
    nginx -t && systemctl reload nginx
    echo "Removed http://$HOST"
    exit 0
fi

SOCK=${PHP_SOCK:-/run/php/php-fpm.sock}
[ -S "$SOCK" ] || { echo "PHP-FPM socket not found: $SOCK (set PHP_SOCK=...)"; exit 1; }

cat > "$CONF" <<NGINX
server {
    listen 80;
    server_name $HOST;
    # The tool connects to databases: this machine only, never the network.
    allow 127.0.0.1;
    deny all;
    location / {
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME $DIR/server.php;
        fastcgi_pass unix:$SOCK;
    }
}
NGINX
ln -sf "$CONF" "$LINK"
if ! nginx -t; then
    rm -f "$LINK" "$CONF"
    echo "nginx rejected the config; nothing was changed."
    exit 1
fi
grep -Eq "^[^#]*[[:space:]]$HOST([[:space:]]|\$)" /etc/hosts || printf '\n127.0.0.1 %s\n' "$HOST" >> /etc/hosts
systemctl reload nginx
echo "Ready: http://$HOST"
