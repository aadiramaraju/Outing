import { useEffect, useState } from "react";
import { apiRequest } from "../api/client.js";

const nameOf = (person) => (person ? [person.first_name, person.last_name].filter(Boolean).join(" ") || person.username || person.employee_id || "—" : "—");
const longDate = (value) => (value ? new Date(`${value}T00:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "");
const time = (value) => (value ? new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "");

/** A simple, read-only summary of one outing: what it is, which cars, who drives, who rides and from where. */
export default function OutingSummary({ outing, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    Promise.all([apiRequest("/assignments/vehicle/"), apiRequest("/assignments/passenger/"), apiRequest("/vehicles/"),
      apiRequest("/drivers/"), apiRequest("/employees/")])
      .then(([cars, riders, vehicles, drivers, employees]) => { if (alive) setData({ cars, riders, vehicles, drivers, employees }); })
      .catch((requestError) => { if (alive) setError(requestError.message || "Could not load this outing."); });
    return () => { alive = false; };
  }, [outing.id]);

  const finished = outing.status === "completed";
  let body = <p className="os-muted">Loading…</p>;
  if (error) body = <p className="os-error">{error}</p>;
  else if (data) {
    const employeeById = new Map(data.employees.map((employee) => [employee.id, employee]));
    const employeeByEmail = new Map(data.employees.filter((employee) => employee.email).map((employee) => [employee.email.toLowerCase(), employee]));
    const vehicleById = new Map(data.vehicles.map((vehicle) => [vehicle.id, vehicle]));
    const driverById = new Map(data.drivers.map((driver) => [driver.id, driver]));
    const cars = data.cars.filter((car) => car.outing === outing.id).map((car) => {
      const driver = driverById.get(car.driver);
      const captain = driver?.email ? employeeByEmail.get(driver.email.toLowerCase()) : null;
      return {
        id: car.id, vehicle: vehicleById.get(car.vehicle), captain: captain ? nameOf(captain) : nameOf(driver), captainId: captain?.id,
        riders: data.riders.filter((rider) => rider.outing_vehicle === car.id)
          .map((rider) => ({ ...rider, person: employeeById.get(rider.employee) }))
          .sort((a, b) => (a.route_order || 99) - (b.route_order || 99) || nameOf(a.person).localeCompare(nameOf(b.person))),
      };
    }).sort((a, b) => (a.vehicle?.name || "").localeCompare(b.vehicle?.name || ""));
    const seated = new Set([...cars.map((car) => car.captainId), ...cars.flatMap((car) => car.riders.map((rider) => rider.employee))].filter(Boolean));
    const coming = (outing.attendees || []).map(Number);
    const notInCar = coming.filter((id) => !seated.has(id)).map((id) => employeeById.get(id)).filter(Boolean);
    const people = cars.reduce((sum, car) => sum + 1 + car.riders.length, 0);

    body = <>
      <div className="os-facts">
        <div><b>{cars.length}</b><span>{cars.length === 1 ? "car" : "cars"}</span></div>
        <div><b>{people}</b><span>{finished ? "people went" : "people in cars"}</span></div>
        <div><b>{coming.length || "—"}</b><span>marked coming</span></div>
        {!finished && <div className={notInCar.length ? "is-warn" : ""}><b>{notInCar.length}</b><span>not in a car yet</span></div>}
      </div>

      {!cars.length ? <p className="os-muted">No cars were set up for this outing.</p> : <div className="os-cars">
        {cars.map((car) => <section className="os-car" key={car.id}>
          <header>
            <div><strong>🚐 {car.vehicle?.name || "Car"}</strong>{car.vehicle?.plate_number && <small>{car.vehicle.plate_number}</small>}</div>
            <span>{car.riders.length + 1}/{car.vehicle?.seat_capacity || 5} seats</span>
          </header>
          <p className="os-captain"><em>Captain</em>{car.captain}</p>
          {car.riders.length ? <ol className="os-riders">{car.riders.map((rider) => <li key={rider.id}>
            <b>{nameOf(rider.person)}</b>
            <small>{rider.pickup_address || "No pickup point"}{rider.pickup_time ? ` · ${time(rider.pickup_time)}` : ""}</small>
            {finished && <i className={rider.pickup_status === "picked_up" ? "is-done" : ""}>{rider.pickup_status === "picked_up" ? "Picked up" : "Not picked up"}</i>}
          </li>)}</ol> : <p className="os-muted">No passengers.</p>}
        </section>)}
      </div>}

      {!finished && notInCar.length > 0 && <div className="os-left"><strong>Coming, but not in a car yet</strong>
        <div>{notInCar.map((person) => <span key={person.id}>{nameOf(person)}</span>)}</div></div>}
    </>;
  }

  return <div className="os">
    <div className="os-head">
      <div>
        <span className={`admin-status admin-status-${outing.status}`}>{finished ? "Finished trip" : outing.status}</span>
        <h2>{outing.name}</h2>
        <p>📅 {longDate(outing.date)}{outing.destination ? <> &nbsp;·&nbsp; 📍 {outing.destination}</> : null}</p>
      </div>
      <button type="button" className="panel-close" onClick={onClose} aria-label="Close">×</button>
    </div>
    {body}
  </div>;
}
