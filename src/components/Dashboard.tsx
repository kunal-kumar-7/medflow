import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { useHospitalData } from "@/contexts/HospitalDataContext";
import { AlertsModal } from "@/components/modals/AlertsModal";
import {
  Activity,
  Bed,
  Calendar,
  Clock,
  Heart,
  User,
  Users,
  TrendingUp,
  AlertTriangle,
  CheckCircle,
  Bell,
  ArrowUpRight,
  Zap
} from "lucide-react";

export function Dashboard() {
  const { getAnalytics, beds, patients, alerts: alertsData } = useHospitalData();
  const analytics = getAnalytics();
  const [isAlertsModalOpen, setIsAlertsModalOpen] = useState(false);

  const activePatients = patients.filter(p => p.status === 'active').length;
  const freeBeds = beds.filter(b => b.status === 'available').length;
  const stats = [
    { title: "Active Patients", value: activePatients.toString(), detail: `${patients.length} on record`, icon: User },
    { title: "Bed Occupancy", value: `${Math.round(analytics.occupancyRate)}%`, detail: `${freeBeds} of ${beds.length} beds free`, icon: Bed },
    { title: "Appointments Today", value: analytics.todayAppointments.toString(), detail: "Scheduled for today", icon: Calendar },
    { title: "Active Staff", value: analytics.activeStaff.toString(), detail: "On the roster", icon: Users },
  ];

  // Bed occupancy per ward, from the real bed list.
  const bedStatus = Object.values(
    beds.reduce<Record<string, { ward: string; total: number; occupied: number; available: number; maintenance: number }>>((acc, bed) => {
      const w = (acc[bed.ward] ??= { ward: bed.ward, total: 0, occupied: 0, available: 0, maintenance: 0 });
      w.total += 1;
      if (bed.status === 'occupied') w.occupied += 1;
      else if (bed.status === 'available') w.available += 1;
      else w.maintenance += 1;
      return acc;
    }, {})
  ).sort((a, b) => b.total - a.total).slice(0, 6);

  // Latest admissions and discharges, from the real patient list.
  const recentActivities = patients
    .flatMap(p => [
      p.admissionDate ? { id: `${p.id}-a`, action: "Patient admitted", patient: p.name, date: p.admissionDate, type: "admission" as const } : null,
      p.dischargeDate ? { id: `${p.id}-d`, action: "Patient discharged", patient: p.name, date: p.dischargeDate, type: "discharge" as const } : null,
    ])
    .filter((a): a is NonNullable<typeof a> => a !== null)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5);

  const alerts = alertsData.filter(a => !a.isRead).slice(0, 3);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold text-gradient-gold flex items-center gap-2">
            <Zap className="w-6 h-6 text-primary" />
            Hospital Dashboard
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Real-time overview of hospital operations
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="text-xs">
            <Clock className="w-3.5 h-3.5 mr-1.5" />
            Just now
          </Button>
          <Button 
            variant="default" 
            size="sm"
            onClick={() => setIsAlertsModalOpen(true)}
            className="text-xs"
          >
            <Bell className="w-3.5 h-3.5 mr-1.5" />
            Alerts ({alertsData.filter(a => !a.isRead).length})
          </Button>
        </div>
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat, index) => (
          <Card key={index}>
            <CardContent className="p-5">
              <div className="flex items-center justify-between mb-4">
                <p className="text-xs font-medium text-muted-foreground">{stat.title}</p>
                <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
                  <stat.icon className="w-4 h-4 text-primary" />
                </div>
              </div>
              <div className="text-3xl font-bold tracking-tight animate-count-up">{stat.value}</div>
              <p className="text-xs text-muted-foreground mt-1">{stat.detail}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Bed Status Overview */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-4">
            <CardTitle className="flex items-center gap-2 text-base">
              <Bed className="w-4 h-4 text-primary" />
              Bed Management
            </CardTitle>
            <CardDescription className="text-xs">
              Real-time bed availability across wards
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {bedStatus.length === 0 && (
              <p className="text-sm text-muted-foreground py-6 text-center">No beds yet. Add beds to see live occupancy here.</p>
            )}
            {bedStatus.map((ward, index) => (
              <div key={index} className="space-y-1.5 p-3 rounded-lg bg-secondary/30 hover:bg-secondary/50 transition-colors">
                <div className="flex justify-between items-center">
                  <span className="font-medium text-sm">{ward.ward}</span>
                  <span className="text-xs text-muted-foreground font-mono">
                    {ward.occupied}/{ward.total}
                  </span>
                </div>
                <Progress 
                  value={(ward.occupied / ward.total) * 100} 
                  className="h-1.5"
                />
                <div className="flex gap-2">
                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 bg-status-occupied/10 text-status-occupied border-status-occupied/20">
                    {ward.occupied} Occ
                  </Badge>
                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 bg-status-available/10 text-status-available border-status-available/20">
                    {ward.available} Free
                  </Badge>
                  {ward.maintenance > 0 && (
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 bg-status-maintenance/10 text-status-maintenance border-status-maintenance/20">
                      {ward.maintenance} Maint
                    </Badge>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        {/* Alerts */}
        <Card>
          <CardHeader className="pb-4">
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="w-4 h-4 text-warning" />
              Active Alerts
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {alerts.length === 0 && (
              <p className="text-sm text-muted-foreground py-6 text-center">No unread alerts.</p>
            )}
            {alerts.map((alert) => (
              <div key={alert.id} className="p-3 rounded-lg border border-border/30 hover:border-primary/20 transition-colors bg-secondary/20">
                <div className="flex items-start gap-2.5">
                  <div className={`w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0 ${
                    alert.type === 'critical' ? 'bg-destructive' : alert.type === 'warning' ? 'bg-warning' : 'bg-muted-foreground'
                  }`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium leading-relaxed">{alert.title}</p>
                    <p className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">{alert.message}</p>
                    <Badge variant="outline" className="mt-1.5 text-[10px] px-1.5 py-0 h-4">
                      {alert.priority}
                    </Badge>
                  </div>
                </div>
              </div>
            ))}
            <Button variant="outline" className="w-full text-xs mt-2" size="sm" onClick={() => setIsAlertsModalOpen(true)}>
              View All Alerts
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Recent Activity */}
      <Card>
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <Activity className="w-4 h-4 text-primary" />
            Recent Activity
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-1">
            {recentActivities.length === 0 && (
              <p className="text-sm text-muted-foreground py-6 text-center">No activity yet. Admitted and discharged patients will appear here.</p>
            )}
            {recentActivities.map((activity) => (
              <div key={activity.id} className="flex items-center gap-3 p-2.5 rounded-lg hover:bg-secondary/30 transition-colors group">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-secondary/60 text-muted-foreground">
                  {activity.type === 'admission' ? <User className="w-3.5 h-3.5" /> : <CheckCircle className="w-3.5 h-3.5" />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-sm">{activity.action}</p>
                  <p className="text-xs text-muted-foreground">{activity.patient}</p>
                </div>
                <span className="text-[10px] text-muted-foreground font-mono">{activity.date}</span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <AlertsModal 
        isOpen={isAlertsModalOpen}
        onClose={() => setIsAlertsModalOpen(false)}
      />
    </div>
  );
}
