# Oracle Cloud Instance - Apache Setup Guide

This guide details the steps to set up an Apache web server on an Oracle Cloud Ubuntu instance, specifically handling the common OCI firewall and permission issues.

## 1. System Update & Apache Installation

```bash
sudo apt update
sudo apt install apache2 -y
sudo systemctl start apache2
sudo systemctl enable apache2
```

## 2. Configure File System Firewall (Internal)

Oracle Ubuntu images block port 80 and 443 by default. Use `iptables` to allow traffic *before* the REJECT rule.

```bash
# Insert ACCEPT rule for HTTP (port 80) at position 5
sudo iptables -I INPUT 5 -p tcp --dport 80 -j ACCEPT

# Insert ACCEPT rule for HTTPS (port 443) at position 6 (before the default REJECT rule)
sudo iptables -I INPUT 6 -p tcp --dport 443 -j ACCEPT

# Save the rules so they persist after reboot
sudo netfilter-persistent save
```

## 3. Configure Web Root & Directory Permissions

If moving the web root to a home directory (e.g., `/home/ubuntu/apps/CLI`):

```bash
# Create directory
mkdir -p /home/ubuntu/apps/CLI

# Grant traversal permissions to parent directories for the web server user
sudo chmod o+x /home/ubuntu
sudo chmod o+x /home/ubuntu/apps

# Ensure directory is owned by the user, with web server as group
sudo chown -R ubuntu:www-data /home/ubuntu/apps/CLI
sudo find /home/ubuntu/apps/CLI -type d -exec chmod 775 {} +
sudo find /home/ubuntu/apps/CLI -type f -exec chmod 664 {} +
```

## 4. Update Apache Configuration

Edit `/etc/apache2/sites-available/000-default.conf` to update `DocumentRoot` and add the required `<Directory>` permissions.

```apache
<VirtualHost *:80>
    DocumentRoot /home/ubuntu/apps/CLI

    <Directory /home/ubuntu/apps/CLI>
        Options Indexes FollowSymLinks
        AllowOverride All
        Require all granted
    </Directory>

    ErrorLog ${APACHE_LOG_DIR}/error.log
    CustomLog ${APACHE_LOG_DIR}/access.log combined
</VirtualHost>
```

Restart Apache after changes:
```bash
sudo systemctl restart apache2
```

## 5. OCI Network Firewall (External)

You must also configure the **Ingress Rules** in the Oracle Cloud Console:
1. Navigate to **Networking** > **Virtual Cloud Networks** > **Your VCN** > **Security Lists**.
2. Edit the **Default Security List**.
3. Add **Ingress Rules** for ports:
   - **80 (HTTP):** Source `0.0.0.0/0`, TCP
   - **443 (HTTPS):** Source `0.0.0.0/0`, TCP

## 6. SSL Configuration (Let's Encrypt)

To secure the domain with HTTPS, install Certbot and the Apache plugin:

```bash
sudo apt update
sudo apt install -y certbot python3-certbot-apache
```

Run Certbot to obtain and configure the certificate (interactive):
```bash
sudo certbot --apache -d cli.rockvegas.co.uk
```

*Note: Choose the option to redirect all HTTP traffic to HTTPS.*

## 7. Web Interface Configuration

The web interface supports model selection and reasoning levels.

- **Model Selection:** Uses the `--model` flag.
- **Thought Levels:** Passed via the `COPILOT_REASONING_EFFORT` environment variable (low, medium, high).

To run the web server:
```bash
npm install
node server.js
```

Ensure `.env` contains `IP_LOCK=true` for production use.
