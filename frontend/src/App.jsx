import { Navigate, Route, Routes } from "react-router";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import { useAuth } from "./auth/AuthContext.jsx";
import DriverDashboard from "./pages/DriverDashboard.jsx";
import LoginPage from "./pages/LoginPage.jsx";
import LiveMapPage from "./pages/LiveMapPage.jsx";
import AdminLayout from "./layouts/AdminLayout.jsx";
import AdminDashboard from "./pages/AdminDashboard.jsx";
import AdminResourcePage from "./pages/AdminResourcePage.jsx";
import AdminAssignmentsPage from "./pages/AdminAssignmentsPage.jsx";
import AdminOutingPreviewPage from "./pages/AdminOutingPreviewPage.jsx";
import EmployeeDashboard from "./pages/EmployeeDashboard.jsx";

function RoleLanding() {
  const { user } = useAuth();
  const destination = user?.role === "driver" ? "/driver" : user?.role === "admin" ? "/admin" : "/employee";
  return <Navigate to={destination} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<ProtectedRoute />}>
        <Route path="/" element={<RoleLanding />} />
      </Route>
      <Route element={<ProtectedRoute roles={["admin"]} />}>
        <Route element={<AdminLayout />}>
          <Route path="/admin" element={<AdminDashboard />} />
          <Route path="/admin/assignments" element={<AdminAssignmentsPage />} />
          <Route path="/admin/outing-preview" element={<AdminOutingPreviewPage />} />
          <Route path="/admin/:resource" element={<AdminResourcePage />} />
        </Route>
        <Route path="/admin/live-map" element={<LiveMapPage />} />
        <Route path="/admin/my-ride" element={<EmployeeDashboard />} />
        <Route path="/admin/my-ride/map" element={<LiveMapPage />} />
      </Route>
      <Route element={<ProtectedRoute roles={["driver", "employee", "admin"]} />}>
        <Route path="/driver" element={<DriverDashboard />} />
      </Route>
      <Route element={<ProtectedRoute roles={["employee", "driver"]} />}>
        <Route path="/employee" element={<EmployeeDashboard />} />
        <Route path="/employee/map" element={<LiveMapPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
