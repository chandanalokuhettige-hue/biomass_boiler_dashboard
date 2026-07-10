import React, { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, AreaChart, Area } from "recharts";
import {
  Thermometer, Wind, Droplets, Flame, Gauge, Activity,
  Waves, Cpu, Wifi, WifiOff, Zap, FlaskConical, CloudRain, RotateCcw, Settings, Power
} from "lucide-react";
import { database } from "./firebaseConfig";
import { ref, onValue, set } from "firebase/database";

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const round = (value, digits = 2) => Number(value.toFixed(digits));

// Convert Turbidity Voltage to NTU: NTU = max(0, round((2.5 - V) * 500))
const voltageToNTU = (v) => {
  if (v <= 0 || v > 2.5) return 0;
  return Math.max(0, Math.round((2.5 - v) * 500));
};

function calculateMetrics(s, a, cumulativeMass) {
  const Tg = a.Tg;
  const Ta = s.ambientTemp;
  const deltaT = Math.max(Tg - Ta, 0.1);
  const O2 = clamp(a.O2, 0, 20.9);
  const CO2_ppm = Math.max(s.co2ppm, 1);
  const CO = a.CO;

  const H = a.H;
  const Mf = a.Mf;
  const Cp = a.Cp;
  const TFW = a.TFW;
  const mf = a.mf;
  const GCV = a.GCV;

  // L1 = (Tg - Ta) / (21 - O2)
  const dryFlueGasLoss = deltaT / Math.max(21 - O2, 0.1);

  // L2 = (CO / (CO + CO2)) * 100
  const coLoss = (CO / Math.max(CO + CO2_ppm, 1)) * 100;

  // L3 = Mf * (Tg - Ta)
  const moistureLoss = Mf * deltaT;

  // L4 = 9 * H * (Tg - Ta) * 0.00024 * 100
  const hydrogenLoss = 9 * H * deltaT * 0.00024 * 100;

  // L5 = [mBD * Cp * (TBD - TFW)] / (mf * GCV) * 100
  const bdFlowLpm = Math.max(s.blowdownFlowRate, 0);
  const blowdownLoss = (bdFlowLpm * Cp * Math.max(s.blowdownTemp - TFW, 0)) / Math.max(mf * GCV, 0.1) * 100;

  // Blowdown Heat Loss Rate in kW: (bdFlowLpm / 60) * Cp * (TBD - TFW)
  const blowdownHeatLossRate = (bdFlowLpm / 60) * Cp * Math.max(s.blowdownTemp - TFW, 0);

  // Cumulative Blowdown Heat Loss in kJ: cumulativeMass * Cp * (TBD - TFW)
  const blowdownHeatLossCumulative = cumulativeMass * Cp * Math.max(s.blowdownTemp - TFW, 0);

  const totalLosses = dryFlueGasLoss + coLoss + moistureLoss + hydrogenLoss + blowdownLoss;
  const efficiency = clamp(100 - totalLosses, 0, 100);

  return {
    dryFlueGasLoss: round(dryFlueGasLoss),
    coLoss: round(coLoss),
    moistureLoss: round(moistureLoss),
    hydrogenLoss: round(hydrogenLoss),
    blowdownLoss: round(blowdownLoss),
    totalLosses: round(totalLosses),
    efficiency: round(efficiency),
    blowdownHeatLossRate: round(blowdownHeatLossRate, 3),
    blowdownHeatLossCumulative: round(blowdownHeatLossCumulative, 1),
    mBD: round(cumulativeMass, 3),
  };
}

const initialSensors = {
  ambientTemp: 0,
  humidity: 0,
  flueGasTemp: 200,
  o2Percent: 6.0,
  co2ppm: 0,
  mqGasRaw: 0,
  waterOutletTemp: 0,
  blowdownTemp: 0,
  blowdownFlowRate: 0,
  turbidity: 2.5, // 2.5V is clean water / 0 NTU
  valveStatus: false,
};

const initialAssumptions = {
  Tg: 200,      // Flue gas temperature (°C)
  O2: 6.0,      // Oxygen concentration (%)
  CO: 150,      // Carbon monoxide concentration (ppm)
  Mf: 0.010,    // Moisture loss factor
  H: 0.06,      // Hydrogen content in biomass fuel
  TFW: 30,      // Feedwater / reference water temperature (°C)
  Cp: 4.186,    // Specific heat capacity of water (kJ/kg°C)
  mf: 0.083,    // Biomass fuel consumption rate (kg/min)
  GCV: 16000,   // Gross calorific value of biomass fuel (kJ/kg)
};

function SourceBadge({ type }) {
  const styles = {
    MEASURED: "bg-emerald-100 text-emerald-700 border-emerald-200",
    SIM: "bg-amber-100 text-amber-700 border-amber-200",
    CALCULATED: "bg-blue-100 text-blue-700 border-blue-200",
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${styles[type] || styles.SIM}`}>
      {type}
    </span>
  );
}

function MetricCard({ title, value, unit, icon: Icon, subtitle, sourceType, color }) {
  const colorMap = {
    emerald: { bg: "bg-emerald-50", text: "text-emerald-600", ring: "ring-emerald-100" },
    blue: { bg: "bg-blue-50", text: "text-blue-600", ring: "ring-blue-100" },
    amber: { bg: "bg-amber-50", text: "text-amber-600", ring: "ring-amber-100" },
    rose: { bg: "bg-rose-50", text: "text-rose-600", ring: "ring-rose-100" },
    violet: { bg: "bg-violet-50", text: "text-violet-600", ring: "ring-violet-100" },
    cyan: { bg: "bg-cyan-50", text: "text-cyan-600", ring: "ring-cyan-100" },
    slate: { bg: "bg-slate-50", text: "text-slate-500", ring: "ring-slate-100" },
  };
  const c = colorMap[color] || colorMap.slate;

  return (
    <Card className="rounded-2xl shadow-sm border border-slate-200/50 bg-white/70 backdrop-blur-md transition-all hover:shadow-md hover:bg-white/90">
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="text-sm font-medium text-slate-500">{title}</p>
              <SourceBadge type={sourceType} />
            </div>
            <div className="mt-2 flex items-end gap-2">
              <span className="text-2xl font-bold tracking-tight text-slate-900">{value}</span>
              <span className="pb-0.5 text-xs font-medium text-slate-500">{unit}</span>
            </div>
            {subtitle ? <p className="mt-2 text-xs font-mono text-slate-400 whitespace-nowrap overflow-hidden text-ellipsis">{subtitle}</p> : null}
          </div>
          <div className={`rounded-2xl p-3 shadow-sm ring-1 ${c.bg} ${c.text} ${c.ring} shrink-0`}>
            <Icon className="h-5 w-5" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function SensorRow({ label, value, sourceType, icon: Icon }) {
  return (
    <div className="group flex items-center justify-between rounded-2xl border border-slate-100 bg-slate-50/50 p-4 transition-all hover:bg-white hover:shadow-sm">
      <div className="flex items-center gap-3">
        {Icon && <Icon className="h-4 w-4 text-slate-400" />}
        <span className="text-sm font-medium text-slate-500">{label}</span>
        <SourceBadge type={sourceType} />
      </div>
      <strong className="text-base font-bold text-slate-900">{value}</strong>
    </div>
  );
}

function SectionHeader({ icon: Icon, title, color }) {
  return (
    <div className="flex items-center gap-2 pt-3 pb-1 px-1">
      <Icon className={`h-4 w-4 ${color}`} />
      <span className={`text-xs font-bold uppercase tracking-widest ${color}`}>{title}</span>
    </div>
  );
}

export default function BiomassBoilerDashboard() {
  const [sensors, setSensors] = useState(initialSensors);
  const [assumptions, setAssumptions] = useState(initialAssumptions);
  const [cumulativeMass, setCumulativeMass] = useState(0);
  const [history, setHistory] = useState([]);
  const [espConnected, setEspConnected] = useState(false);
  const [espData, setEspData] = useState(null);

  // Perform calculations ONLY when data is actively received from Firebase
  const metrics = useMemo(() => {
    if (!espConnected) {
      return {
        dryFlueGasLoss: 0,
        coLoss: 0,
        moistureLoss: 0,
        hydrogenLoss: 0,
        blowdownLoss: 0,
        totalLosses: 0,
        efficiency: 0,
        blowdownHeatLossRate: 0,
        blowdownHeatLossCumulative: 0,
        mBD: 0,
      };
    }
    return calculateMetrics(sensors, assumptions, cumulativeMass);
  }, [sensors, assumptions, cumulativeMass, espConnected]);

  const isValveOpen = espConnected && sensors.valveStatus;

  // -------- Firebase: Listen for ESP32 data --------
  useEffect(() => {
    const sensorRef = ref(database, "/sensorData");
    const unsubscribe = onValue(
      sensorRef,
      (snapshot) => {
        const data = snapshot.val();
        if (data) {
          setEspData(data);

          setSensors((prev) => {
            const next = { ...prev };
            if (data.temperature !== undefined) next.ambientTemp = data.temperature;
            if (data.humidity !== undefined) next.humidity = data.humidity;
            if (data.gasValue !== undefined) next.mqGasRaw = data.gasValue;
            if (data.co2ppm !== undefined) next.co2ppm = data.co2ppm;
            if (data.waterOutletTemp !== undefined) next.waterOutletTemp = data.waterOutletTemp;
            if (data.blowdownTemp !== undefined) next.blowdownTemp = data.blowdownTemp;
            if (data.blowdownFlowRate !== undefined) next.blowdownFlowRate = data.blowdownFlowRate;
            if (data.turbidity !== undefined) next.turbidity = data.turbidity;
            if (data.valveStatus !== undefined) next.valveStatus = data.valveStatus;
            else if (data.valve !== undefined) next.valveStatus = (data.valve === "OPEN");
            return next;
          });
        }
      },
      (error) => {
        console.error("Firebase read error:", error);
      }
    );
    return () => unsubscribe();
  }, []);

  // Monitor connection health & force measured values to 0 when offline
  useEffect(() => {
    let timeoutId;
    if (espData) {
      setEspConnected(true);
      timeoutId = setTimeout(() => {
        setEspConnected(false);
        setSensors(initialSensors); // Reset sensors to 0
      }, 10000);
    } else {
      setEspConnected(false);
      setSensors(initialSensors); // Reset sensors to 0
    }
    return () => clearTimeout(timeoutId);
  }, [espData]);

  // -------- Real-time Integration of Cumulative Mass --------
  useEffect(() => {
    if (!espConnected) return; // Integrate only when actively connected

    let lastTime = Date.now();
    const interval = setInterval(() => {
      const now = Date.now();
      const dtSeconds = (now - lastTime) / 1000;
      lastTime = now;

      setSensors((currentSensors) => {
        if (currentSensors.blowdownFlowRate > 0.05) {
          setCumulativeMass((prev) => prev + (currentSensors.blowdownFlowRate / 60) * dtSeconds);
        }
        return currentSensors;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [espConnected]);

  // -------- Blowdown Control State --------
  const [controlSettings, setControlSettings] = useState({
    turbidityTrigger: 150,  // NTU - valve opens above this
    turbiditySafe: 80,      // NTU - valve closes below this
    maxBlowdownTime: 10,    // seconds
    manualOverride: false,  // manual valve open/close
    manualValveOpen: false, // desired valve state when override is active
  });
  const [controlSyncing, setControlSyncing] = useState(false);

  // Write control settings to Firebase so ESP32 can read them
  const pushControlToFirebase = async (newSettings) => {
    setControlSyncing(true);
    try {
      await set(ref(database, "/controlSettings"), {
        turbidityTrigger: newSettings.turbidityTrigger,
        turbiditySafe: newSettings.turbiditySafe,
        maxBlowdownTime: newSettings.maxBlowdownTime,
        manualOverride: newSettings.manualOverride,
        manualValveOpen: newSettings.manualValveOpen,
        updatedAt: Date.now(),
      });
    } catch (err) {
      console.error("Failed to write control settings:", err);
    } finally {
      setControlSyncing(false);
    }
  };

  const updateControl = (patch) => {
    const next = { ...controlSettings, ...patch };
    setControlSettings(next);
    pushControlToFirebase(next);
  };

  // Read control settings from Firebase on mount (in case another session set them)
  useEffect(() => {
    const controlRef = ref(database, "/controlSettings");
    const unsubscribe = onValue(controlRef, (snapshot) => {
      const data = snapshot.val();
      if (data) {
        setControlSettings((prev) => ({
          ...prev,
          turbidityTrigger: data.turbidityTrigger ?? prev.turbidityTrigger,
          turbiditySafe: data.turbiditySafe ?? prev.turbiditySafe,
          maxBlowdownTime: data.maxBlowdownTime ?? prev.maxBlowdownTime,
          manualOverride: data.manualOverride ?? prev.manualOverride,
          manualValveOpen: data.manualValveOpen ?? prev.manualValveOpen,
        }));
      }
    });
    return () => unsubscribe();
  }, []);

  // Seed history on mount (Initialize with 0s)
  useEffect(() => {
    const seed = [];
    for (let i = 0; i < 18; i += 1) {
      seed.push({
        t: `${i + 1}`,
        efficiency: 0,
        flue: assumptions.Tg,
        o2: assumptions.O2,
        co2: 0,
        mqGas: 0,
        bdHeatLoss: 0,
        bdTemp: 0,
        turbidity: 0,
      });
    }
    setHistory(seed);
  }, []);

  // Update history trend ONLY when online and receiving data
  useEffect(() => {
    if (!espConnected) return;

    setHistory((prev) => {
      const nextId = prev.length > 0 ? parseInt(prev[prev.length - 1].t, 10) + 1 : prev.length + 1;
      return [...prev, {
        t: `${nextId}`,
        efficiency: metrics.efficiency,
        flue: round(assumptions.Tg),
        o2: round(assumptions.O2),
        co2: round(sensors.co2ppm),
        mqGas: round(sensors.mqGasRaw),
        bdHeatLoss: metrics.blowdownHeatLossRate,
        bdTemp: round(sensors.blowdownTemp),
        turbidity: voltageToNTU(sensors.turbidity),
      }].slice(-24);
    });
  }, [metrics.efficiency, sensors.co2ppm, sensors.mqGasRaw, sensors.blowdownTemp, sensors.turbidity, metrics.blowdownHeatLossRate, assumptions.Tg, assumptions.O2, espConnected]);

  const losses = [
    { name: "Dry Flue Gas (L1)", value: metrics.dryFlueGasLoss },
    { name: "CO Formation (L2)", value: metrics.coLoss },
    { name: "Moisture Loss (L3)", value: metrics.moistureLoss },
    { name: "Hydrogen Loss (L4)", value: metrics.hydrogenLoss },
    { name: "Blowdown Loss (L5)", value: metrics.blowdownLoss },
  ];

  const hasEspData = espConnected && espData;

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/50 p-4 md:p-8 font-sans selection:bg-emerald-200 selection:text-emerald-900">
      <div className="mx-auto max-w-7xl space-y-6">

        {/* ===== HEADER CARD ===== */}
        <div className="grid gap-4 lg:grid-cols-[1.6fr_0.9fr]">
          <Card className="group relative overflow-hidden rounded-[32px] border border-slate-200/50 bg-white shadow-xl transition-all hover:shadow-emerald-900/10">
            <div className="absolute -inset-x-20 -top-20 h-40 w-[200%] rotate-12 bg-gradient-to-r from-emerald-500/10 via-emerald-400/5 to-transparent blur-3xl opacity-50" />
            <CardContent className="relative p-7 md:p-10">
              <div className="flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
                <div className="max-w-xl">
                  <div className="mb-4 flex flex-wrap items-center gap-2">
                    {hasEspData ? (
                      <Badge className="rounded-full bg-emerald-100 px-3 py-1 text-emerald-700 border border-emerald-200 hover:bg-emerald-200 shadow-sm">
                        <Wifi className="mr-1.5 h-3 w-3" />
                        <span className="mr-1.5 flex h-2 w-2 rounded-full bg-emerald-500 animate-pulse"></span>
                        ESP32 Connected
                      </Badge>
                    ) : (
                      <Badge className="rounded-full bg-amber-100 px-3 py-1 text-amber-700 border border-amber-200 hover:bg-amber-200 shadow-sm">
                        <WifiOff className="mr-1.5 h-3 w-3" />
                        Waiting for ESP32
                      </Badge>
                    )}
                    <Badge variant="secondary" className="rounded-full bg-slate-100 border border-slate-200 text-slate-600 font-medium">
                      {hasEspData ? "ESP32 → Firebase → Web" : "Offline Mode"}
                    </Badge>
                    <Badge className={`rounded-full px-3 py-1 border transition-all ${isValveOpen ? 'bg-rose-100 text-rose-700 border-rose-200' : 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                      <Waves className="mr-1 h-3.5 w-3.5 animate-pulse" />
                      Valve: {isValveOpen ? "OPEN" : "CLOSED"}
                    </Badge>
                  </div>
                  <h1 className="text-4xl font-bold tracking-tight lg:text-5xl text-slate-900">
                    Biomass Boiler Efficiency Dashboard
                  </h1>
                  <p className="mt-4 text-slate-600 leading-relaxed text-sm md:text-base font-normal">
                    {hasEspData
                      ? "Real-time measurements from ESP32 sensors — DHT22, MH-Z19C, DS18B20, MQ gas, flow & turbidity sensors with adaptive blowdown control."
                      : "No active connection to the ESP32. Measured values are set to 0. Efficiency and loss calculations will resume once data is received from Firebase."
                    }
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-3 self-start sm:flex-nowrap md:min-w-[240px]">
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 px-4 transition-colors hover:bg-slate-100 min-w-[120px]">
                    <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-slate-500"><Cpu className="h-3.5 w-3.5 text-slate-400" /> Controller</div>
                    <div className="mt-1.5 text-base font-bold tracking-tight text-slate-900">ESP32</div>
                  </div>
                  <div className={`rounded-2xl border p-3 px-4 transition-colors min-w-[110px] ${hasEspData ? 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100' : 'border-slate-200 bg-slate-50 hover:bg-slate-100'}`}>
                    <div className={`flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest ${hasEspData ? 'text-emerald-600' : 'text-slate-500'}`}>
                      {hasEspData ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5 text-slate-400" />}
                      Status
                    </div>
                    <div className={`mt-1.5 text-base font-bold tracking-tight ${hasEspData ? 'text-emerald-700' : 'text-slate-900'}`}>
                      {hasEspData ? "Online" : "Offline"}
                    </div>
                  </div>
                </div>
              </div>

              {/* ===== TOP 3 BIG METRICS ===== */}
              <div className="mt-10 grid gap-4 md:grid-cols-3 relative z-10">

                {/* 1. Overall Boiler Efficiency */}
                <div className="rounded-3xl border border-slate-200 bg-white p-6 text-slate-900 shadow-xl shadow-slate-200/20 flex flex-col justify-between min-h-[170px]">
                  <div>
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-bold uppercase tracking-wider text-slate-500">Estimated Boiler Efficiency</p>
                      <SourceBadge type="CALCULATED" />
                    </div>
                    <div className="mt-4 flex items-end gap-2">
                      <span className="text-6xl font-black tracking-tighter text-slate-900">{metrics.efficiency}</span>
                      <span className="pb-2 text-xl font-bold text-slate-500">%</span>
                    </div>
                  </div>
                  <Progress value={metrics.efficiency} className="mt-6 h-3 bg-slate-100 shadow-inner" />
                </div>

                {/* 2. Total Losses */}
                <div className="rounded-3xl border border-rose-200 bg-rose-50 p-6 flex flex-col justify-between min-h-[170px]">
                  <div>
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-bold uppercase tracking-wider text-rose-500">Total Losses</p>
                      <SourceBadge type="CALCULATED" />
                    </div>
                    <div className="mt-4 flex items-end gap-2 text-rose-900">
                      <span className="text-6xl font-black tracking-tighter">{metrics.totalLosses}</span>
                      <span className="pb-2 text-xl font-bold text-rose-500">%</span>
                    </div>
                  </div>
                  <div className="mt-6 text-xs font-semibold text-rose-600">Sum of L1 + L2 + L3 + L4 + L5</div>
                </div>

                {/* 3. Cumulative Blowdown Heat Loss */}
                <div className="rounded-3xl border border-blue-200 bg-blue-50 p-6 flex flex-col justify-between min-h-[170px]">
                  <div>
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-bold uppercase tracking-wider text-blue-700">Cumulative Blowdown Loss</p>
                      <SourceBadge type="CALCULATED" />
                    </div>
                    <div className="mt-2 flex items-end gap-2 text-blue-900">
                      <span className="text-5xl font-black tracking-tighter">{metrics.blowdownHeatLossCumulative}</span>
                      <span className="pb-1.5 text-lg font-bold text-blue-700">kJ</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs text-blue-600 font-semibold">
                      <span>Mass: {metrics.mBD} kg</span>
                      <span>Rate: {metrics.blowdownHeatLossRate} kW</span>
                    </div>
                  </div>
                  <button
                    onClick={() => setCumulativeMass(0)}
                    className="mt-4 flex items-center justify-center gap-1.5 w-full py-1.5 rounded-xl bg-white border border-blue-200 text-xs font-bold text-blue-700 hover:bg-blue-100 transition-colors shadow-sm animate-none"
                    disabled={!espConnected}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset Accumulator
                  </button>
                </div>

              </div>
            </CardContent>
          </Card>

          {/* ===== LIVE SENSOR READINGS PANEL ===== */}
          <Card className="rounded-[32px] border border-slate-200/60 bg-white/70 shadow-xl shadow-slate-200/40 backdrop-blur-xl overflow-y-auto max-h-[680px]">
            <CardHeader className="p-7 pb-4">
              <CardTitle className="text-xl font-bold text-slate-800 flex items-center gap-2">
                <Activity className="w-5 h-5 text-emerald-500" />
                All Sensor Readings
              </CardTitle>
              <p className="text-xs text-slate-400 mt-1">11 parameters — MEASURED • SIM • CALCULATED</p>
            </CardHeader>
            <CardContent className="grid gap-2 px-7 pb-7">
              {/* Environmental */}
              <SectionHeader icon={Thermometer} title="Environmental" color="text-orange-500" />
              <SensorRow icon={Thermometer} label="Ambient Temp (DHT)" value={`${round(sensors.ambientTemp)} °C`} sourceType="MEASURED" />
              <SensorRow icon={Droplets} label="Humidity (DHT)" value={`${round(sensors.humidity)} %`} sourceType="MEASURED" />

              {/* Combustion */}
              <SectionHeader icon={Flame} title="Combustion" color="text-rose-500" />
              <SensorRow icon={Flame} label="Assumed Flue Gas Temp" value={`${round(assumptions.Tg)} °C`} sourceType="SIM" />
              <SensorRow icon={Wind} label="Assumed O₂ Concentration" value={`${round(assumptions.O2)} %`} sourceType="SIM" />
              <SensorRow icon={FlaskConical} label="CO₂ Concentration (MH-Z19C)" value={`${round(sensors.co2ppm)} ppm`} sourceType="MEASURED" />
              <SensorRow icon={Gauge} label="MQ Gas Trend" value={`${round(sensors.mqGasRaw)} raw`} sourceType="MEASURED" />

              {/* Water / Blowdown */}
              <SectionHeader icon={Waves} title="Water & Blowdown" color="text-blue-500" />
              <SensorRow icon={Thermometer} label="Water Outlet Temp (DS18B20)" value={`${round(sensors.waterOutletTemp)} °C`} sourceType="MEASURED" />
              <SensorRow icon={Thermometer} label="Blowdown Temp (DS18B20)" value={`${round(sensors.blowdownTemp)} °C`} sourceType="MEASURED" />
              <SensorRow icon={Waves} label="Blowdown Flow Rate" value={`${round(sensors.blowdownFlowRate)} L/min`} sourceType="MEASURED" />
              <SensorRow icon={CloudRain} label="Turbidity" value={espConnected ? `${voltageToNTU(sensors.turbidity)} NTU (${round(sensors.turbidity)} V)` : "0 NTU (0 V)"} sourceType="MEASURED" />
            </CardContent>
          </Card>
        </div>

        {/* ===== CALCULATED VALUES ONLY ===== */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <MetricCard title="Dry Flue Gas Loss" value={metrics.dryFlueGasLoss} unit="%" icon={Wind} subtitle="L1 = (Tg − Ta) / (21 − O₂)" sourceType="CALCULATED" color="slate" />
          <MetricCard title="CO Formation Loss" value={metrics.coLoss} unit="%" icon={Gauge} subtitle="L2 = (CO / (CO + CO₂)) × 100" sourceType="CALCULATED" color="slate" />
          <MetricCard title="Moisture Loss" value={metrics.moistureLoss} unit="%" icon={Droplets} subtitle="L3 = Mf × (Tg − Ta)" sourceType="CALCULATED" color="slate" />
          <MetricCard title="Hydrogen Loss" value={metrics.hydrogenLoss} unit="%" icon={Flame} subtitle="L4 = 9H(Tg − Ta) × 0.024" sourceType="CALCULATED" color="slate" />
          <MetricCard title="Blowdown Loss" value={metrics.blowdownLoss} unit="%" icon={Waves} subtitle="L5 = [mBD × Cp × (TBD − TFW)] / (mf × GCV) × 100" sourceType="CALCULATED" color="rose" />
        </div>

        {/* ===== TABS: CHARTS / BREAKDOWN / FORMULA / CONFIG ===== */}
        <Tabs defaultValue="charts" className="space-y-4">
          <TabsList className="grid w-full grid-cols-5 rounded-2xl bg-white p-1 shadow-sm">
            <TabsTrigger value="charts" className="rounded-xl font-bold">Live Charts</TabsTrigger>
            <TabsTrigger value="breakdown" className="rounded-xl font-bold">Loss Breakdown</TabsTrigger>
            <TabsTrigger value="formula" className="rounded-xl font-bold">Formula & Logic</TabsTrigger>
            <TabsTrigger value="control" className="rounded-xl font-bold flex items-center gap-1.5"><Power className="w-3.5 h-3.5" /> Blowdown Control</TabsTrigger>
            <TabsTrigger value="assumptions" className="rounded-xl font-bold flex items-center gap-1.5"><Settings className="w-3.5 h-3.5" /> Config</TabsTrigger>
          </TabsList>

          {/* Tab Content: Charts */}
          <TabsContent value="charts" className="grid gap-4 sm:grid-cols-2 mt-4">

            {/* Efficiency Trend */}
            <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm hover:shadow-md transition-shadow">
              <CardHeader className="pb-2"><CardTitle className="text-sm font-bold uppercase tracking-wider text-slate-500">Efficiency Trend (%)</CardTitle></CardHeader>
              <CardContent className="h-80">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={history} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorEfficiency" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                    <XAxis dataKey="t" tick={{ fill: '#64748b', fontSize: 12 }} tickLine={false} axisLine={false} />
                    <YAxis domain={[0, 100]} tick={{ fill: '#64748b', fontSize: 12 }} tickLine={false} axisLine={false} />
                    <Tooltip contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                    <Area type="monotone" dataKey="efficiency" stroke="#10b981" strokeWidth={3} fillOpacity={1} fill="url(#colorEfficiency)" name="Efficiency (%)" />
                  </AreaChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            {/* Blowdown Parameters */}
            <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm hover:shadow-md transition-shadow">
              <CardHeader className="pb-2"><CardTitle className="text-sm font-bold uppercase tracking-wider text-slate-500">Blowdown Parameters</CardTitle></CardHeader>
              <CardContent className="h-80">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={history} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                    <XAxis dataKey="t" tick={{ fill: '#64748b', fontSize: 12 }} tickLine={false} axisLine={false} />
                    <YAxis tick={{ fill: '#64748b', fontSize: 12 }} tickLine={false} axisLine={false} />
                    <Tooltip contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                    <Line type="monotone" dataKey="bdTemp" stroke="#f43f5e" strokeWidth={3} dot={false} name="Blowdown Temp (°C)" />
                    <Line type="monotone" dataKey="bdHeatLoss" stroke="#8b5cf6" strokeWidth={3} dot={false} name="Heat Loss Rate (kW)" />
                    <Line type="monotone" dataKey="turbidity" stroke="#06b6d4" strokeWidth={3} dot={false} name="Turbidity (NTU)" />
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            {/* CO₂ Concentration Trend */}
            <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm hover:shadow-md transition-shadow">
              <CardHeader className="pb-2"><CardTitle className="text-sm font-bold uppercase tracking-wider text-slate-500">CO₂ Concentration (ppm)</CardTitle></CardHeader>
              <CardContent className="h-80">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={history} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorCo2" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                    <XAxis dataKey="t" tick={{ fill: '#64748b', fontSize: 12 }} tickLine={false} axisLine={false} />
                    <YAxis tick={{ fill: '#64748b', fontSize: 12 }} tickLine={false} axisLine={false} />
                    <Tooltip contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                    <Area type="monotone" dataKey="co2" stroke="#8b5cf6" strokeWidth={3} fillOpacity={1} fill="url(#colorCo2)" name="CO₂ (ppm)" />
                  </AreaChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            {/* MQ Gas Sensor Trend */}
            <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm hover:shadow-md transition-shadow">
              <CardHeader className="pb-2"><CardTitle className="text-sm font-bold uppercase tracking-wider text-slate-500">MQ Gas Sensor Trend</CardTitle></CardHeader>
              <CardContent className="h-80">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={history} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorMqGas" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#6366f1" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                    <XAxis dataKey="t" tick={{ fill: '#64748b', fontSize: 12 }} tickLine={false} axisLine={false} />
                    <YAxis tick={{ fill: '#64748b', fontSize: 12 }} tickLine={false} axisLine={false} />
                    <Tooltip contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                    <Area type="monotone" dataKey="mqGas" stroke="#6366f1" strokeWidth={3} fillOpacity={1} fill="url(#colorMqGas)" name="MQ Gas (raw)" />
                  </AreaChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

          </TabsContent>

          {/* Tab Content: Breakdown */}
          <TabsContent value="breakdown" className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr] mt-4">
            <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm hover:shadow-md transition-shadow">
              <CardHeader><CardTitle className="text-lg font-bold text-slate-800">Loss Components</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                {losses.map((item) => (
                  <div key={item.name}>
                    <div className="mb-2 flex items-center justify-between text-sm">
                      <span className="text-slate-600 font-semibold">{item.name}</span>
                      <span className="font-bold text-slate-900">{item.value}%</span>
                    </div>
                    <Progress value={Math.min(item.value, 100)} className="h-3" />
                  </div>
                ))}
                <div className="pt-4 border-t border-slate-200/60 space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-blue-600 font-medium">Blowdown Heat Loss (Rate)</span>
                    <span className="font-bold text-blue-900">{metrics.blowdownHeatLossRate} kW</span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-violet-600 font-medium">Cumulative Blowdown Heat Loss</span>
                    <span className="font-bold text-violet-900">{metrics.blowdownHeatLossCumulative} kJ</span>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm hover:shadow-md transition-shadow">
              <CardHeader><CardTitle className="text-lg font-bold text-slate-800">Water-Side & Blowdown Parameters</CardTitle></CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-2xl bg-slate-50 p-4 border border-slate-100">
                  <div className="flex items-center gap-2 text-slate-500"><Thermometer className="h-4 w-4 text-emerald-500" /> Water Outlet Temp</div>
                  <div className="mt-2 text-2xl font-bold">{round(sensors.waterOutletTemp)} °C</div>
                  <p className="mt-1 text-xs text-slate-400">DS18B20 Temp Probe 1</p>
                </div>
                <div className="rounded-2xl bg-slate-50 p-4 border border-slate-100">
                  <div className="flex items-center gap-2 text-slate-500"><Thermometer className="h-4 w-4 text-rose-500" /> Blowdown Temp</div>
                  <div className="mt-2 text-2xl font-bold">{round(sensors.blowdownTemp)} °C</div>
                  <p className="mt-1 text-xs text-slate-400">DS18B20 Temp Probe 2</p>
                </div>
                <div className="rounded-2xl bg-blue-50 p-4 border border-blue-100">
                  <div className="flex items-center gap-2 text-blue-500"><Waves className="h-4 w-4" /> Blowdown Flow</div>
                  <div className="mt-2 text-2xl font-bold">{round(sensors.blowdownFlowRate)} L/min</div>
                  <p className="mt-1 text-xs text-blue-400">Flow Rate Sensor</p>
                </div>
                <div className="rounded-2xl bg-cyan-50 p-4 border border-cyan-100">
                  <div className="flex items-center gap-2 text-cyan-500"><CloudRain className="h-4 w-4" /> Turbidity NTU</div>
                  <div className="mt-2 text-2xl font-bold">{espConnected ? voltageToNTU(sensors.turbidity) : 0} NTU</div>
                  <p className="mt-1 text-xs text-cyan-400">Analog Voltage: {espConnected ? round(sensors.turbidity) : 0} V</p>
                </div>
                <div className="rounded-2xl bg-violet-50 p-4 border border-violet-100 sm:col-span-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-violet-500"><Zap className="h-4 w-4" /> Cumulative Mass & Heat</div>
                    <button
                      onClick={() => setCumulativeMass(0)}
                      className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider rounded-lg bg-white border border-violet-200 text-violet-700 hover:bg-violet-100 transition-colors shadow-sm"
                      disabled={!espConnected}
                    >
                      Reset
                    </button>
                  </div>
                  <div className="mt-2 text-xl font-bold text-slate-900">{metrics.blowdownHeatLossCumulative} kJ</div>
                  <p className="mt-1 text-xs text-violet-500">Cumulative discharged water: {metrics.mBD} kg</p>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Tab Content: Formula */}
          <TabsContent value="formula" className="mt-4">
            <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm hover:shadow-md transition-shadow">
              <CardHeader><CardTitle className="text-lg font-bold text-slate-800">Formula Mapping Used in Dashboard</CardTitle></CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-2">
                <div className="space-y-4 text-sm leading-6 text-slate-700">
                  <div className="rounded-2xl bg-slate-50 p-4 border border-slate-100">
                    <strong className="text-slate-900">Dry Flue Gas Loss (L1)</strong>
                    <div className="font-mono mt-1 text-xs bg-slate-100/80 p-2 rounded-lg">L1 = (Tg − Ta) / (21 − O₂)</div>
                    <span className="text-xs text-slate-500 block mt-1">Tg: Assumed Flue Gas Temp (°C), Ta: Measured Ambient Temp (°C), O₂: Assumed Oxygen (%)</span>
                  </div>
                  <div className="rounded-2xl bg-slate-50 p-4 border border-slate-100">
                    <strong className="text-slate-900">CO Formation Loss (L2)</strong>
                    <div className="font-mono mt-1 text-xs bg-slate-100/80 p-2 rounded-lg">L2 = (CO / (CO + CO₂)) × 100</div>
                    <span className="text-xs text-slate-500 block mt-1">CO: Assumed Carbon Monoxide (ppm), CO₂: Measured Carbon Dioxide (ppm)</span>
                  </div>
                  <div className="rounded-2xl bg-slate-50 p-4 border border-slate-100">
                    <strong className="text-slate-900">Moisture Loss (L3)</strong>
                    <div className="font-mono mt-1 text-xs bg-slate-100/80 p-2 rounded-lg">L3 = Mf × (Tg − Ta)</div>
                    <span className="text-xs text-slate-500 block mt-1">Mf: Assumed Moisture Loss Factor coefficient</span>
                  </div>
                </div>
                <div className="space-y-4 text-sm leading-6 text-slate-700">
                  <div className="rounded-2xl bg-slate-50 p-4 border border-slate-100">
                    <strong className="text-slate-900">Hydrogen Loss (L4)</strong>
                    <div className="font-mono mt-1 text-xs bg-slate-100/80 p-2 rounded-lg">L4 = 9 × H × (Tg − Ta) × 0.00024 × 100</div>
                    <span className="text-xs text-slate-500 block mt-1">H: Assumed hydrogen fractional content of fuel</span>
                  </div>
                  <div className="rounded-2xl bg-slate-50 p-4 border border-slate-100">
                    <strong className="text-slate-900">Blowdown Loss (L5)</strong>
                    <div className="font-mono mt-1 text-xs bg-slate-100/80 p-2 rounded-lg">L5 = [mBD × Cp × (TBD − TFW)] / (mf × GCV) × 100</div>
                    <span className="text-xs text-slate-500 block mt-1">mBD: Instantaneous flow rate (kg/min), Cp: 4.186, TFW: Feedwater Temp (°C), mf: Fuel consumption (kg/min), GCV: Gross Calorific Value (kJ/kg)</span>
                  </div>
                  <div className="rounded-2xl bg-emerald-50 p-4 border border-emerald-100">
                    <strong className="text-emerald-950">Boiler Efficiency (η_est)</strong>
                    <div className="font-mono mt-1 text-xs bg-emerald-100/60 p-2 rounded-lg">η_est = 100 − (L1 + L2 + L3 + L4 + L5)</div>
                    <span className="text-xs text-emerald-700 block mt-1">Estimated boiler efficiency derived via indirect heat-loss method.</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Tab Content: Assumptions & Config */}
          <TabsContent value="assumptions" className="mt-4">
            <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm">
              <CardHeader>
                <CardTitle className="text-lg font-bold text-slate-800 flex items-center gap-2">
                  <Settings className="w-5 h-5 text-emerald-500" />
                  Assumed Constants Configuration
                </CardTitle>
                <p className="text-xs text-slate-400 mt-1">Configure parameters not measured by the university prototype sensors</p>
              </CardHeader>
              <CardContent className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 p-6 pt-2">

                {/* Tg */}
                <div className="rounded-2xl border border-slate-200/60 bg-white p-4 shadow-sm">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Flue Gas Temp (Tg)</label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      value={assumptions.Tg}
                      onChange={(e) => setAssumptions({ ...assumptions, Tg: parseFloat(e.target.value) || 0 })}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <span className="text-sm font-semibold text-slate-400">°C</span>
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400 leading-normal">Assumed temperature of the exhaust flue gases leaving the boiler.</p>
                </div>

                {/* O2 */}
                <div className="rounded-2xl border border-slate-200/60 bg-white p-4 shadow-sm">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Oxygen Concentration (O₂)</label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      max="20.9"
                      value={assumptions.O2}
                      onChange={(e) => setAssumptions({ ...assumptions, O2: parseFloat(e.target.value) || 0 })}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <span className="text-sm font-semibold text-slate-400">%</span>
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400 leading-normal">Assumed excess oxygen level in combustion exhaust gases.</p>
                </div>

                {/* CO */}
                <div className="rounded-2xl border border-slate-200/60 bg-white p-4 shadow-sm">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Carbon Monoxide (CO)</label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      value={assumptions.CO}
                      onChange={(e) => setAssumptions({ ...assumptions, CO: parseFloat(e.target.value) || 0 })}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <span className="text-sm font-semibold text-slate-400">ppm</span>
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400 leading-normal">Assumed carbon monoxide concentration in exhaust stream.</p>
                </div>

                {/* Mf */}
                <div className="rounded-2xl border border-slate-200/60 bg-white p-4 shadow-sm">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Moisture Loss Factor (Mf)</label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      step="0.001"
                      value={assumptions.Mf}
                      onChange={(e) => setAssumptions({ ...assumptions, Mf: parseFloat(e.target.value) || 0 })}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400 leading-normal">Factor reflecting losses due to moisture content in the fuel source.</p>
                </div>

                {/* H */}
                <div className="rounded-2xl border border-slate-200/60 bg-white p-4 shadow-sm">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Fuel Hydrogen Content (H)</label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="1"
                      value={assumptions.H}
                      onChange={(e) => setAssumptions({ ...assumptions, H: parseFloat(e.target.value) || 0 })}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <span className="text-sm font-semibold text-slate-400">(fraction)</span>
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400 leading-normal">Hydrogen content ratio in the biomass fuel source (e.g. 0.06 for 6%).</p>
                </div>

                {/* TFW */}
                <div className="rounded-2xl border border-slate-200/60 bg-white p-4 shadow-sm">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Feedwater Temp (TFW)</label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      value={assumptions.TFW}
                      onChange={(e) => setAssumptions({ ...assumptions, TFW: parseFloat(e.target.value) || 0 })}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <span className="text-sm font-semibold text-slate-400">°C</span>
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400 leading-normal">Reference feedwater temperature entering the boiler vessel.</p>
                </div>

                {/* Cp */}
                <div className="rounded-2xl border border-slate-200/60 bg-white p-4 shadow-sm">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Specific Heat (Cp)</label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      step="0.001"
                      value={assumptions.Cp}
                      onChange={(e) => setAssumptions({ ...assumptions, Cp: parseFloat(e.target.value) || 0 })}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <span className="text-xs font-semibold text-slate-400">kJ/kg°C</span>
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400 leading-normal">Specific heat capacity coefficient of the discharge liquid.</p>
                </div>

                {/* mf */}
                <div className="rounded-2xl border border-slate-200/60 bg-white p-4 shadow-sm">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Fuel Consumption Rate (mf)</label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      step="0.001"
                      value={assumptions.mf}
                      onChange={(e) => setAssumptions({ ...assumptions, mf: parseFloat(e.target.value) || 0 })}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <span className="text-xs font-semibold text-slate-400">kg/min</span>
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400 leading-normal">Assumed biomass fuel feed rate consumed by the boiler system.</p>
                </div>

                {/* GCV */}
                <div className="rounded-2xl border border-slate-200/60 bg-white p-4 shadow-sm">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Fuel Gross Calorific Value (GCV)</label>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="number"
                      value={assumptions.GCV}
                      onChange={(e) => setAssumptions({ ...assumptions, GCV: parseFloat(e.target.value) || 0 })}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <span className="text-xs font-semibold text-slate-400">kJ/kg</span>
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400 leading-normal">Energy content density value (heating value) of the biomass fuel source.</p>
                </div>

              </CardContent>
            </Card>
          </TabsContent>

          {/* Tab Content: Blowdown Control */}
          <TabsContent value="control" className="mt-4">
            <div className="grid gap-4 lg:grid-cols-2">

              {/* Left: Turbidity Thresholds & Max Time */}
              <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm">
                <CardHeader>
                  <CardTitle className="text-lg font-bold text-slate-800 flex items-center gap-2">
                    <CloudRain className="w-5 h-5 text-cyan-500" />
                    Turbidity Blowdown Thresholds
                  </CardTitle>
                  <p className="text-xs text-slate-400 mt-1">Set NTU trigger and safe values — pushed to Firebase for ESP32 to read</p>
                </CardHeader>
                <CardContent className="space-y-6 p-6 pt-2">

                  {/* Trigger NTU */}
                  <div className="rounded-2xl border border-rose-200/60 bg-rose-50/30 p-5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold uppercase tracking-wider text-rose-600">Trigger Threshold (Open Valve)</label>
                      <span className="text-2xl font-black text-rose-700">{controlSettings.turbidityTrigger} <span className="text-sm font-semibold">NTU</span></span>
                    </div>
                    <input
                      type="range"
                      min="50"
                      max="500"
                      step="5"
                      value={controlSettings.turbidityTrigger}
                      onChange={(e) => updateControl({ turbidityTrigger: parseInt(e.target.value) })}
                      className="w-full mt-3 h-2 bg-rose-200 rounded-lg appearance-none cursor-pointer accent-rose-500"
                    />
                    <div className="flex justify-between text-[10px] text-rose-400 mt-1 font-semibold"><span>50 NTU</span><span>500 NTU</span></div>
                    <p className="mt-2 text-[10px] text-slate-400 leading-normal">Solenoid valve will <strong>OPEN</strong> when turbidity rises above this value.</p>
                  </div>

                  {/* Safe NTU */}
                  <div className="rounded-2xl border border-emerald-200/60 bg-emerald-50/30 p-5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold uppercase tracking-wider text-emerald-600">Safe Threshold (Close Valve)</label>
                      <span className="text-2xl font-black text-emerald-700">{controlSettings.turbiditySafe} <span className="text-sm font-semibold">NTU</span></span>
                    </div>
                    <input
                      type="range"
                      min="10"
                      max="300"
                      step="5"
                      value={controlSettings.turbiditySafe}
                      onChange={(e) => updateControl({ turbiditySafe: parseInt(e.target.value) })}
                      className="w-full mt-3 h-2 bg-emerald-200 rounded-lg appearance-none cursor-pointer accent-emerald-500"
                    />
                    <div className="flex justify-between text-[10px] text-emerald-400 mt-1 font-semibold"><span>10 NTU</span><span>300 NTU</span></div>
                    <p className="mt-2 text-[10px] text-slate-400 leading-normal">Solenoid valve will <strong>CLOSE</strong> when turbidity drops below this value.</p>
                  </div>

                  {/* Max Blowdown Time */}
                  <div className="rounded-2xl border border-amber-200/60 bg-amber-50/30 p-5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold uppercase tracking-wider text-amber-600">Max Blowdown Time</label>
                      <span className="text-2xl font-black text-amber-700">{controlSettings.maxBlowdownTime} <span className="text-sm font-semibold">sec</span></span>
                    </div>
                    <input
                      type="range"
                      min="3"
                      max="60"
                      step="1"
                      value={controlSettings.maxBlowdownTime}
                      onChange={(e) => updateControl({ maxBlowdownTime: parseInt(e.target.value) })}
                      className="w-full mt-3 h-2 bg-amber-200 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                    <div className="flex justify-between text-[10px] text-amber-400 mt-1 font-semibold"><span>3 sec</span><span>60 sec</span></div>
                    <p className="mt-2 text-[10px] text-slate-400 leading-normal">Safety limit — valve will <strong>CLOSE</strong> after this duration even if turbidity is still high.</p>
                  </div>

                </CardContent>
              </Card>

              {/* Right: Manual Override & Live Status */}
              <div className="space-y-4">

                {/* Manual Valve Override */}
                <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm">
                  <CardHeader>
                    <CardTitle className="text-lg font-bold text-slate-800 flex items-center gap-2">
                      <Power className="w-5 h-5 text-violet-500" />
                      Manual Valve Override
                    </CardTitle>
                    <p className="text-xs text-slate-400 mt-1">Force the solenoid valve open or closed, bypassing automatic turbidity control</p>
                  </CardHeader>
                  <CardContent className="p-6 pt-2 space-y-4">
                    <div className="flex items-center justify-between rounded-2xl border border-slate-200 p-4 bg-white">
                      <div>
                        <p className="text-sm font-bold text-slate-700">Override Mode</p>
                        <p className="text-xs text-slate-400 mt-0.5">{controlSettings.manualOverride ? "Manual control active — automatic logic bypassed" : "Automatic turbidity-based control active"}</p>
                      </div>
                      <button
                        onClick={() => updateControl({ manualOverride: !controlSettings.manualOverride, manualValveOpen: false })}
                        className={`relative inline-flex h-7 w-14 items-center rounded-full transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 ${
                          controlSettings.manualOverride ? 'bg-violet-500 focus:ring-violet-500' : 'bg-slate-300 focus:ring-slate-400'
                        }`}
                      >
                        <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
                          controlSettings.manualOverride ? 'translate-x-8' : 'translate-x-1'
                        }`} />
                      </button>
                    </div>

                    {controlSettings.manualOverride && (
                      <div className="grid grid-cols-2 gap-3">
                        <button
                          onClick={() => updateControl({ manualValveOpen: true })}
                          className={`flex flex-col items-center justify-center gap-2 rounded-2xl border-2 p-6 transition-all ${
                            controlSettings.manualValveOpen
                              ? 'border-rose-400 bg-rose-50 shadow-lg shadow-rose-100'
                              : 'border-slate-200 bg-white hover:border-rose-300 hover:bg-rose-50/50'
                          }`}
                        >
                          <Power className={`h-8 w-8 ${controlSettings.manualValveOpen ? 'text-rose-600' : 'text-slate-400'}`} />
                          <span className={`text-sm font-bold ${controlSettings.manualValveOpen ? 'text-rose-700' : 'text-slate-500'}`}>OPEN VALVE</span>
                          <span className="text-[10px] text-slate-400">Energize relay</span>
                        </button>
                        <button
                          onClick={() => updateControl({ manualValveOpen: false })}
                          className={`flex flex-col items-center justify-center gap-2 rounded-2xl border-2 p-6 transition-all ${
                            !controlSettings.manualValveOpen
                              ? 'border-emerald-400 bg-emerald-50 shadow-lg shadow-emerald-100'
                              : 'border-slate-200 bg-white hover:border-emerald-300 hover:bg-emerald-50/50'
                          }`}
                        >
                          <Power className={`h-8 w-8 ${!controlSettings.manualValveOpen ? 'text-emerald-600' : 'text-slate-400'}`} />
                          <span className={`text-sm font-bold ${!controlSettings.manualValveOpen ? 'text-emerald-700' : 'text-slate-500'}`}>CLOSE VALVE</span>
                          <span className="text-[10px] text-slate-400">De-energize relay</span>
                        </button>
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* Live Blowdown Status */}
                <Card className="rounded-[24px] border border-slate-200/50 bg-white/70 backdrop-blur-sm shadow-sm">
                  <CardHeader>
                    <CardTitle className="text-lg font-bold text-slate-800 flex items-center gap-2">
                      <Activity className="w-5 h-5 text-emerald-500" />
                      Live Blowdown Status
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="grid gap-3 p-6 pt-2">
                    <div className="flex items-center justify-between rounded-xl bg-slate-50 p-3 border border-slate-100">
                      <span className="text-sm text-slate-500 font-medium">Valve Status</span>
                      <Badge className={`rounded-full px-3 py-1 font-bold ${
                        isValveOpen ? 'bg-rose-100 text-rose-700 border-rose-200' : 'bg-emerald-100 text-emerald-700 border-emerald-200'
                      }`}>{isValveOpen ? "OPEN" : "CLOSED"}</Badge>
                    </div>
                    <div className="flex items-center justify-between rounded-xl bg-slate-50 p-3 border border-slate-100">
                      <span className="text-sm text-slate-500 font-medium">Turbidity Now</span>
                      <span className="text-sm font-bold text-slate-900">{espConnected ? `${voltageToNTU(sensors.turbidity)} NTU` : "— NTU"}</span>
                    </div>
                    <div className="flex items-center justify-between rounded-xl bg-slate-50 p-3 border border-slate-100">
                      <span className="text-sm text-slate-500 font-medium">Blowdown Flow</span>
                      <span className="text-sm font-bold text-slate-900">{espConnected ? `${round(sensors.blowdownFlowRate)} L/min` : "— L/min"}</span>
                    </div>
                    <div className="flex items-center justify-between rounded-xl bg-slate-50 p-3 border border-slate-100">
                      <span className="text-sm text-slate-500 font-medium">Blowdown Temp</span>
                      <span className="text-sm font-bold text-slate-900">{espConnected ? `${round(sensors.blowdownTemp)} °C` : "— °C"}</span>
                    </div>
                    <div className="flex items-center justify-between rounded-xl bg-slate-50 p-3 border border-slate-100">
                      <span className="text-sm text-slate-500 font-medium">Control Mode</span>
                      <Badge className={`rounded-full px-3 py-1 font-bold ${
                        controlSettings.manualOverride ? 'bg-violet-100 text-violet-700 border-violet-200' : 'bg-blue-100 text-blue-700 border-blue-200'
                      }`}>{controlSettings.manualOverride ? "MANUAL" : "AUTO"}</Badge>
                    </div>
                    <div className={`mt-1 rounded-xl p-3 text-center text-xs font-semibold ${
                      controlSyncing ? 'bg-amber-50 text-amber-600 border border-amber-200' : 'bg-emerald-50 text-emerald-600 border border-emerald-200'
                    }`}>
                      {controlSyncing ? "Syncing to Firebase…" : "Settings synced to Firebase ✓"}
                    </div>
                  </CardContent>
                </Card>

              </div>
            </div>
          </TabsContent>

        </Tabs>
      </div>
    </div>
  );
}
