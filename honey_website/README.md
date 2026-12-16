# Honey Website

This repository contains source code to deploy the honey website used for FP-Agent on Heroku.
The honey website is located in [static_sites/](./static_sites) and the web server code is in [server.py](server.py) and [util/](./util).

The design of this honey website is largely based on the honey website used in FP-Inconsistent [[paper]](https://dl.acm.org/doi/10.1145/3730567.3732919) [[repo]](https://github.com/hariv/fp_inconsistent).

## Requirements

### Dependencies

- Python 3.13
- [uv](https://docs.astral.sh/uv/)

### Setup

This repository uses [uv](https://docs.astral.sh/uv/) to manage dependencies.

1. Create virtual environment
    ```bash
    uv init
    ```
2. Install dependencies
    ```bash
    uv sync
    ```
3. If setting up PostgreSQL database, follow [Database Tables](#database-tables)
4. Download `.mmdb` files from [MaxMind](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data/#integrating-geolite-databases-and-web-services) into [util/](./util) and update the placeholder within [util/requests.py](./util/requests.py).

### Environment Variables

`PORT`: specifies port number to run the web server on

`DATABASE_URL`: specifies the PostgreSQL database connection URL

### IP Addresses

- We use GeoLite2 to store ASNs and location information from IP addresses and obtain IP address.
- The honey site does not store IP addresses or ASN/location data when anonymity is specified.

### Database Tables

Create the following tables with the described columns:

**requests**

- _req_id_ of type integer (primary key)
- _website_version_ of type varchar
- _endpoint_ of type varchar
- _req_type_ of type varchar
- _req_headers_ of type text
- _req_body_ of type text
- _req_ts_ of type timestamp

**improper_requests**

- _req_id_ of type integer (primary key)
- _website_version_ of type varchar
- _endpoint_ of type varchar
- _req_type_ of type varchar
- _req_headers_ of type text
- _req_body_ of type text
- _req_ts_ of type timestamp

**experiment_times**

- _exp_id_ of type integer (primary key)
- _website_version_ of type varchar
- _webpage_ of type varchar
- _start_req_ of type integer (foreign key referencing a requests' req_id)
- _end_req_ of type integer (foreign key referencing a requests' req_id)

SQL queries to create the tables are provided in [schema.sql](./schema.sql).

### Creating Multiple Website Versions

- Create a text file named `versions.txt` at the repository root, where each line contains a 10-character random string.
- Each random version will automatically be deployed at `<domain_name>/<version>/`.
