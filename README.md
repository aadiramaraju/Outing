# OutingMate

OutingMate manages company outings, vehicle and passenger assignments, pickup details, and explicitly started driver location sharing.

## Current increment

The backend foundation, normalized data model, JWT authentication, personal outing API, admin management APIs, and live location sockets are in `backend/`. The frontend includes login, role routing, employee trip summary, driver trip controls, role-scoped live maps, and admin management for people, vehicles, outings, and assignments.

## Available API routes

- `POST /api/auth/login/` accepts `identifier` (username, email, or employee ID) and `password`.
- `POST /api/auth/refresh/` accepts a refresh token and returns a new access token.
- `POST /api/auth/logout/` requires a bearer access token and the caller's refresh token; it blacklists that refresh token.
- `GET /api/assignments/my-outing/` returns only the signed-in employee's or driver's assigned trips.
- Admin-only CRUD routes: `/api/employees/`, `/api/drivers/`, `/api/vehicles/`, `/api/outings/`, `/api/assignments/vehicle/`, and `/api/assignments/passenger/`.
- Driver trip controls: `POST /api/tracking/start/`, `POST /api/tracking/location/`, and `POST /api/tracking/stop/`.
- Pickup status: `PATCH /api/pickups/{pickup_id}/status/` (assigned driver during an active trip).
- Authorized map reads: `GET /api/tracking/latest/` and `GET /api/tracking/outing/{outing_id}/`.
- Live location socket: `wss://<host>/ws/outings/{outing_id}/?access_token=<access-jwt>`; it sends `initial_locations` first, then `location` messages. The socket closes when the short-lived access token expires.

Employee pickup addresses are returned only for that employee. Drivers receive pickup details for passengers assigned to their vehicle.
Admin `DELETE` requests deactivate employees, drivers, and vehicles or cancel an outing, preserving historical assignments.
GPS sharing starts only after the assigned driver calls the start endpoint. Location history is disabled by default; set `STORE_LOCATION_HISTORY=true` only with an approved retention policy.
The local channel layer is in-memory. Production deployments with multiple ASGI workers must set `CHANNEL_REDIS_URL` and use Redis-backed Channels groups.

## Start the backend

Requires Python 3.11+ and MySQL for a persistent deployment. SQLite is used by default for local model development.

```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
py -m pip install -r requirements.txt
py manage.py check
py manage.py makemigrations outing
py manage.py migrate
py manage.py createsuperuser
py manage.py runserver
```

For MySQL, set `DB_ENGINE=mysql`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, and `DB_PORT` in the environment before starting Django. Set a strong `DJANGO_SECRET_KEY`, `DJANGO_DEBUG=false`, and suitable `DJANGO_ALLOWED_HOSTS` outside local development.

In local development, Django allows the Vite origins on port 5173. For a deployed frontend, set `DJANGO_CORS_ALLOWED_ORIGINS` to its exact HTTPS origin(s).

## Start the frontend

```powershell
cd frontend
Copy-Item .env.example .env.local
npm install
npm run dev
```

The login page calls Django at the URL in `VITE_API_BASE_URL`. The signed-in session is stored in `sessionStorage` and cleared when the user signs out.
Drivers sign in at `/driver`. GPS permission is requested only after pressing **Start Trip**; the browser posts a fix about every eight seconds while the page is active. Use HTTPS on deployed sites, because browser geolocation requires a secure context.
Admins can open `/admin/live-map`; employees can open `/employee/map`. The map uses OpenStreetMap tiles with attribution. For production traffic, follow the [OpenStreetMap tile usage policy](https://operations.osmfoundation.org/policies/tiles/) or configure another tile provider.
Admins can manage people, vehicles, outings, and vehicle/passenger assignments from the sidebar at `/admin`.

## Production deployment outline

The deployment templates target a Linux VPS with Nginx, MySQL, Redis, and HTTPS. Replace `outingmate.example.com` and `/srv/outingmate` in the templates for the actual host and install path.

1. Create a restricted `outingmate` service account and deploy the project under `/srv/outingmate`.
2. Create a MySQL database/user and Redis databases for Channels and the Django cache. Copy `backend/.env.production.example` to `/etc/outingmate/backend.env`, fill in strong secrets, and restrict the file to the service account.
3. In `backend`, create the virtual environment and install `requirements-production.txt`; then run `manage.py migrate`, `manage.py createsuperuser`, and `manage.py collectstatic --noinput`.
4. In `frontend`, set `VITE_API_BASE_URL=https://outingmate.example.com/api` and `VITE_WS_BASE_URL=wss://outingmate.example.com/ws`, then run `npm install` and `npm run build`.
5. Install the templates from `deployment/systemd/` and `deployment/nginx/`, provision the TLS certificate, then enable the Gunicorn, Daphne, and Nginx services.
6. Run `manage.py check --deploy`, verify admin/API and WebSocket access through HTTPS, and confirm that database backups and a location-history retention policy are configured.

Gunicorn serves REST and Django admin. Daphne serves the Channels ASGI endpoint. Nginx sends `/api/` and `/admin/` to Gunicorn, `/ws/` to Daphne, `/static/` to collected Django assets, and other paths to the Vite build. The WebSocket location disables access logging because browser clients pass short-lived JWTs in its query string.

## Model notes

- User accounts have one role and use Django's password hashing.
- Employee and driver details are separate one-to-one profiles.
- An outing can have many outing-vehicle assignments; each has a driver.
- Passenger assignments carry individual pickup data and status.
- The latest vehicle location is stored separately from optional history.
- Capacity and duplicate passenger validation are enforced in model validation and will also be applied at the API boundary.
- Location history requires a retention policy before production use.
