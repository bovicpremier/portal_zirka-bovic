import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useSession } from "./session";
import { AppSplash } from "./ui";
import Shell from "./pages/Shell";
import { AcceptInvite, ForgotPassword, Login, ResetPassword } from "./pages/Auth";
import Dashboard from "./pages/Dashboard";
import Jobs from "./pages/Jobs";
import Growth from "./pages/Growth";
import Prospects from "./pages/Prospects";
import JobDetail from "./pages/JobDetail";
import ReviewCenter from "./pages/ReviewCenter";
import { ProjectDetail, Projects } from "./pages/Projects";
import Team from "./pages/Team";
import Performance from "./pages/Performance";
import Messages from "./pages/Messages";
import CalendarPage from "./pages/Calendar";
import Reports from "./pages/Reports";
import Settings from "./pages/Settings";
import Admin from "./pages/Admin";

function RequireAuth({ children }) {
  const { loading, user } = useSession();
  const loc = useLocation();
  if (loading) return <AppSplash />;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  return children;
}

function Home() {
  const { workspaces, user } = useSession();
  const last = Number(localStorage.getItem("portal.lastCompany"));
  const ws = workspaces.find((w) => w.company.id === last) || workspaces[0];
  if (ws) return <Navigate to={`/c/${ws.company.id}`} replace />;
  if (user?.is_super_admin) return <Navigate to="/admin" replace />;
  return (
    <div className="auth-form" style={{ minHeight: "100%" }}>
      <div className="panel"><h1>No workspace yet</h1><p className="muted">Your account isn't a member of any company workspace. Ask an administrator to invite you.</p></div>
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/accept-invite" element={<AcceptInvite />} />
      <Route path="/" element={<RequireAuth><Home /></RequireAuth>} />
      <Route path="/admin/*" element={<RequireAuth><Shell admin /></RequireAuth>}>
        <Route path="*" element={<Admin />} />
      </Route>
      <Route path="/c/:cid" element={<RequireAuth><Shell /></RequireAuth>}>
        <Route index element={<Dashboard />} />
        <Route path="jobs" element={<Jobs />} />
        <Route path="jobs/:jobId" element={<JobDetail />} />
        <Route path="review" element={<ReviewCenter />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/:projectId" element={<ProjectDetail />} />
        <Route path="team" element={<Team />} />
        <Route path="performance" element={<Performance />} />
        <Route path="performance/:userId" element={<Performance />} />
        <Route path="messages" element={<Messages />} />
        <Route path="calendar" element={<CalendarPage />} />
        <Route path="growth" element={<Growth />} />
        <Route path="prospects" element={<Prospects />} />
        <Route path="reports" element={<Reports />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
