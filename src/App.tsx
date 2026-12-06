import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { HospitalDataProvider } from "@/contexts/HospitalDataContext";
import { useThemeColor } from "@/hooks/useThemeColor";
import { motion, AnimatePresence } from "framer-motion";
import { Sidebar } from "./components/Sidebar";
import { SoundToggle } from "./components/SoundToggle";
import { AIAssistant } from "./components/AIAssistant";
import { Loader2 } from "lucide-react";
import { lazy, Suspense } from "react";

const Dashboard = lazy(() => import("./components/Dashboard").then(m => ({ default: m.Dashboard })));
const PatientManagement = lazy(() => import("./components/PatientManagement").then(m => ({ default: m.PatientManagement })));
const BedManagement = lazy(() => import("./components/BedManagement").then(m => ({ default: m.BedManagement })));
const Appointments = lazy(() => import("./components/Appointments").then(m => ({ default: m.Appointments })));
const Admissions = lazy(() => import("./components/Admissions").then(m => ({ default: m.Admissions })));
const Orders = lazy(() => import("./components/Orders").then(m => ({ default: m.Orders })));
const NursingStation = lazy(() => import("./components/NursingStation").then(m => ({ default: m.NursingStation })));
const Medications = lazy(() => import("./components/Medications").then(m => ({ default: m.Medications })));
const Billing = lazy(() => import("./components/Billing").then(m => ({ default: m.Billing })));
const StaffScheduling = lazy(() => import("./components/StaffScheduling").then(m => ({ default: m.StaffScheduling })));
const Analytics = lazy(() => import("./components/Analytics").then(m => ({ default: m.Analytics })));
const Compliance = lazy(() => import("./components/Compliance").then(m => ({ default: m.Compliance })));
const Notifications = lazy(() => import("./components/Notifications").then(m => ({ default: m.Notifications })));
const Settings = lazy(() => import("./components/Settings").then(m => ({ default: m.Settings })));
const NotFound = lazy(() => import("./pages/NotFound"));
const Login = lazy(() => import("./pages/Login"));
const Landing = lazy(() => import("./pages/Landing"));

const queryClient = new QueryClient();

const PageLoader = () => (
  <div className="min-h-[60vh] flex items-center justify-center">
    <Loader2 className="w-8 h-8 animate-spin text-primary" />
  </div>
);

const PageTransition = ({ children }: { children: React.ReactNode }) => {
  const location = useLocation();
  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={location.pathname}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -6 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
};

const Layout = ({ children }: { children: React.ReactNode }) => (
  <div className="min-h-screen bg-background flex w-full">
    <Sidebar />
    <main className="flex-1 min-w-0 flex flex-col">
      <header className="h-12 flex items-center justify-end px-4 gap-2">
        <SoundToggle />
      </header>
      <div className="flex-1 overflow-auto p-4 sm:p-6 pt-0">
        <PageTransition>
          {children}
        </PageTransition>
      </div>
    </main>
    <AIAssistant />
  </div>
);

function ProtectedRoute({ children, allowedRoles }: { children: React.ReactNode; allowedRoles?: string[] }) {
  const { user, role, loading, isVisitor } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!user && !isVisitor) return <Navigate to="/login" replace />;
  
  if (!isVisitor && allowedRoles && role && !allowedRoles.includes(role)) {
    return <Navigate to="/dashboard" replace />;
  }

  return <Layout>{children}</Layout>;
}

function ThemeLoader() {
  useThemeColor();
  return null;
}

function AppRoutes() {
  const { user, loading, isVisitor } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <Suspense fallback={<PageLoader />}>
    <Routes>
      <Route path="/login" element={(user || isVisitor) ? <Navigate to="/dashboard" replace /> : <PageTransition><Login /></PageTransition>} />
      <Route path="/" element={(user || isVisitor) ? <Navigate to="/dashboard" replace /> : <PageTransition><Landing /></PageTransition>} />
      <Route path="/landing" element={<Navigate to="/" replace />} />
      <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
      <Route path="/patients" element={<ProtectedRoute allowedRoles={['admin','doctor','nurse']}><PatientManagement /></ProtectedRoute>} />
      <Route path="/beds" element={<ProtectedRoute><BedManagement /></ProtectedRoute>} />
      <Route path="/appointments" element={<ProtectedRoute allowedRoles={['admin','doctor','receptionist']}><Appointments /></ProtectedRoute>} />
      <Route path="/admissions" element={<ProtectedRoute allowedRoles={['admin','receptionist']}><Admissions /></ProtectedRoute>} />
      <Route path="/orders" element={<ProtectedRoute allowedRoles={['admin','doctor']}><Orders /></ProtectedRoute>} />
      <Route path="/nursing" element={<ProtectedRoute allowedRoles={['admin','doctor','nurse']}><NursingStation /></ProtectedRoute>} />
      <Route path="/medications" element={<ProtectedRoute allowedRoles={['admin','doctor','nurse']}><Medications /></ProtectedRoute>} />
      <Route path="/billing" element={<ProtectedRoute allowedRoles={['admin','receptionist']}><Billing /></ProtectedRoute>} />
      <Route path="/staff" element={<ProtectedRoute allowedRoles={['admin']}><StaffScheduling /></ProtectedRoute>} />
      <Route path="/analytics" element={<ProtectedRoute allowedRoles={['admin','doctor']}><Analytics /></ProtectedRoute>} />
      <Route path="/compliance" element={<ProtectedRoute allowedRoles={['admin']}><Compliance /></ProtectedRoute>} />
      <Route path="/notifications" element={<ProtectedRoute><Notifications /></ProtectedRoute>} />
      <Route path="/settings" element={<ProtectedRoute allowedRoles={['admin']}><Settings /></ProtectedRoute>} />
      <Route path="*" element={<NotFound />} />
    </Routes>
    </Suspense>
  );
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <AuthProvider>
      <HospitalDataProvider>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <BrowserRouter>
            <ThemeLoader />
            <AppRoutes />
          </BrowserRouter>
        </TooltipProvider>
      </HospitalDataProvider>
    </AuthProvider>
  </QueryClientProvider>
);

export default App;
