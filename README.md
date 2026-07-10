# Biomass Boiler Monitoring and Adaptive Blowdown Control Prototype

## Project Title

**Design and Implementation of Adaptive Control Framework for Biomass Boilers to Increase Thermal Efficiency and Reduce Fuel Consumption**

This README explains the equations, assumptions, measured values, simulated/manual values, and calculation logic used in the ESP32-based prototype and web dashboard.

---

## 1. Prototype Scope

This system is a **university demonstration prototype**. It is **not directly connected to an actual industrial biomass boiler**.

The prototype demonstrates the following functions:

1. Reading sensor values using an ESP32.
2. Sending sensor data to a web dashboard.
3. Displaying measured and assumed values clearly.
4. Estimating boiler-related losses using a simplified indirect heat-loss model.
5. Measuring blowdown flow and blowdown temperature.
6. Detecting water cloudiness using a turbidity sensor.
7. Opening/closing a 12 V normally closed solenoid valve using a single-channel relay.
8. Estimating blowdown heat loss during valve operation.

The final dashboard output must be labelled as:

> **Estimated Boiler Efficiency (%)**

It should not be labelled as certified or actual industrial boiler efficiency.

---

## 2. Sensors and Actuator Used

| Component | Measurement / Function | Dashboard Type |
|---|---|---|
| ESP32 Type-C Dev Board | Main controller and data processing | Controller |
| MH-Z19C CO₂ Sensor | CO₂ concentration / CO₂ trend | Measured |
| MQ Gas Sensor | Gas quality / smoke trend | Measured trend only |
| DHT22 / DHT11 Humidity Sensor | Ambient humidity and ambient temperature | Measured |
| DS18B20 Temperature Probe 1 | Water outlet temperature | Measured |
| DS18B20 Temperature Probe 2 | Blowdown water temperature | Measured |
| Turbidity Sensor | Water cloudiness / blowdown trigger | Measured |
| Flow Rate Sensor | Blowdown flow rate | Measured |
| Single-Channel Relay | Switches solenoid valve power | Control output |
| 12 V Normally Closed Solenoid Valve | Prototype blowdown actuator | Controlled output |

---

## 3. Recommended ESP32 Pin Allocation

| Signal | ESP32 Pin | Interface | Note |
|---|---:|---|---|
| MH-Z19C TX to ESP32 RX | GPIO16 | UART2 RX | CO₂ sensor communication |
| MH-Z19C RX to ESP32 TX | GPIO17 | UART2 TX | CO₂ sensor communication |
| DS18B20 Water Outlet | GPIO4 | 1-Wire | Use 4.7 kΩ pull-up to 3.3 V |
| DS18B20 Blowdown | GPIO14 | 1-Wire | Use 4.7 kΩ pull-up to 3.3 V |
| DHT22 / DHT11 | GPIO25 | Digital | Humidity and ambient temperature |
| MQ Gas Sensor AO | GPIO34 | ADC | ESP32 max input is 3.3 V |
| Turbidity Sensor AO | GPIO35 | ADC | ESP32 max input is 3.3 V |
| Flow Sensor Signal | GPIO27 | Digital interrupt | Pulse counting |
| Relay IN | GPIO26 | Digital output | Controls 12 V solenoid valve |

> **Important:** ESP32 GPIO pins are not 5 V tolerant. If any sensor output is 5 V, use a voltage divider or level shifter before connecting to ESP32.

---

## 4. Measured, Assumed, and Calculated Values

### 4.1 Measured Values

These values come directly from sensors:

| Symbol / Variable | Meaning | Source |
|---|---|---|
| `Ta` | Ambient temperature | DHT sensor |
| `RH` | Ambient humidity | DHT sensor |
| `CO2` | Carbon dioxide concentration | MH-Z19C sensor |
| `MQ_raw` | MQ gas trend raw value | MQ gas sensor ADC |
| `T_out` | Water outlet temperature | DS18B20 probe 1 |
| `TBD` | Blowdown water temperature | DS18B20 probe 2 |
| `Turbidity_raw` / `Turbidity_NTU` | Water cloudiness | Turbidity sensor |
| `QBD` | Blowdown flow rate | Flow rate sensor |
| `Valve_Status` | Valve open/closed state | Relay control output |

### 4.2 Assumed / Simulated Dashboard Values

These values are not measured by the current prototype and are entered as fixed dashboard constants:

| Symbol | Meaning | Recommended Assumed Value | Unit / Format |
|---|---|---:|---|
| `Tg` | Flue gas temperature | 200 | °C |
| `O2` | Oxygen concentration | 6.0 | % |
| `CO` | Carbon monoxide concentration | 150 | ppm |
| `Mf` | Moisture loss factor | 0.010 | coefficient |
| `H` | Hydrogen content in biomass fuel | 0.06 | decimal fraction |
| `TFW` | Feedwater / reference water temperature | 30 | °C |
| `Cp` | Specific heat capacity of water | 4.186 | kJ/kg°C |
| `mf` | Biomass fuel consumption rate | 0.083 | kg/min |
| `GCV` | Gross calorific value of biomass fuel | 16000 | kJ/kg |

### 4.3 Calculated Values

These are calculated by the ESP32 or dashboard:

| Variable | Meaning |
|---|---|
| `mBD` | Blowdown water mass |
| `Q_loss_BD` | Blowdown heat loss in kJ |
| `L1` | Dry flue gas loss indicator |
| `L2` | CO formation loss indicator |
| `L3` | Moisture loss indicator |
| `L4` | Hydrogen loss indicator |
| `L5` | Blowdown loss percentage |
| `eta_est` | Estimated boiler efficiency |

---

## 5. Dashboard Equations

The dashboard uses a simplified indirect heat-loss calculation model.

### 5.1 Dry Flue Gas Loss

```text
L1 = (Tg - Ta) / (21 - O2)
```

Where:

- `L1` = dry flue gas loss indicator
- `Tg` = assumed flue gas temperature (°C)
- `Ta` = measured ambient temperature (°C)
- `O2` = assumed oxygen concentration (%)

Recommended dashboard label:

> **Dry Flue Gas Loss Indicator**

---

### 5.2 CO Formation Loss

```text
L2 = CO / (CO + CO2)
```

Where:

- `L2` = CO formation loss indicator
- `CO` = assumed carbon monoxide concentration (ppm)
- `CO2` = measured CO₂ concentration from MH-Z19C (ppm)

Important:

- `CO` and `CO2` must use the same unit.
- In this prototype, `CO` is assumed because the MQ gas sensor is only used as a gas trend sensor.
- The MQ sensor should not be treated as an accurate calibrated CO sensor.

Recommended dashboard label:

> **CO Formation Loss Indicator**

---

### 5.3 Moisture Loss

```text
L3 = Mf × (Tg - Ta)
```

Where:

- `L3` = moisture loss indicator
- `Mf` = assumed moisture loss factor
- `Tg` = assumed flue gas temperature (°C)
- `Ta` = measured ambient temperature (°C)

Recommended dashboard label:

> **Moisture Loss Indicator**

---

### 5.4 Hydrogen Loss

```text
L4 = 9 × H × (Tg - Ta) × 0.00024 × 100
```

Where:

- `L4` = hydrogen loss indicator
- `H` = assumed hydrogen fraction in biomass fuel
- `Tg` = assumed flue gas temperature (°C)
- `Ta` = measured ambient temperature (°C)

Important:

- If hydrogen content is assumed as 6%, enter `H = 0.06`, not `H = 6`.

Recommended dashboard label:

> **Hydrogen Loss Indicator**

---

### 5.5 Blowdown Loss

```text
L5 = [mBD × Cp × (TBD - TFW)] / (mf × GCV) × 100
```

Where:

- `L5` = blowdown loss percentage
- `mBD` = blowdown water mass (kg)
- `Cp` = specific heat capacity of water = 4.186 kJ/kg°C
- `TBD` = measured blowdown water temperature (°C)
- `TFW` = assumed feedwater/reference temperature (°C)
- `mf` = assumed fuel consumption rate (kg/min)
- `GCV` = assumed gross calorific value of biomass fuel (kJ/kg)

Recommended dashboard label:

> **Blowdown Loss (%)**

---

### 5.6 Overall Estimated Boiler Efficiency

```text
eta_est = 100 - (L1 + L2 + L3 + L4 + L5)
```

Where:

- `eta_est` = estimated boiler efficiency (%)
- `L1` = dry flue gas loss indicator
- `L2` = CO formation loss indicator
- `L3` = moisture loss indicator
- `L4` = hydrogen loss indicator
- `L5` = blowdown loss

Recommended dashboard label:

> **Estimated Boiler Efficiency (%)**

---

## 6. Blowdown Mass and Heat Loss Calculation

The system has **only one flow rate sensor**, and it is installed on the blowdown line.

### 6.1 Blowdown Volume

If flow rate is measured in L/min:

```text
Volume_BD_L = Flow_L_min × Time_s / 60
```

### 6.2 Blowdown Water Mass

For water:

```text
mBD_kg ≈ Volume_BD_L
```

This approximation is used because 1 L of water is approximately 1 kg.

### 6.3 Blowdown Heat Loss

```text
Q_loss_BD = mBD × Cp × (TBD - TFW)
```

Where:

- `Q_loss_BD` = blowdown heat loss (kJ)
- `mBD` = blowdown water mass (kg)
- `Cp` = 4.186 kJ/kg°C
- `TBD` = measured blowdown temperature (°C)
- `TFW` = assumed reference/feedwater temperature (°C)

---

## 7. Blowdown Control Logic

The turbidity sensor is used as the trigger for the solenoid valve.

### 7.1 Valve Opening Condition

```text
If turbidity >= TURBIDITY_TRIGGER:
    Open solenoid valve
```

Recommended initial trigger value:

```text
TURBIDITY_TRIGGER = 150 NTU
```

### 7.2 Valve Closing Conditions

```text
Close solenoid valve if any of the following are true:

1. Turbidity <= TURBIDITY_SAFE
2. Maximum blowdown time is reached
3. No flow is detected after valve opening
4. Blowdown heat loss exceeds safety limit
```

Recommended initial safe value:

```text
TURBIDITY_SAFE = 80 NTU
```

Recommended maximum open time:

```text
MAX_BLOWDOWN_TIME = 10 seconds
```

---

## 8. Dashboard Display Labels

Use these dashboard labels to avoid confusion:

| Dashboard Field | Recommended Label | Type |
|---|---|---|
| Ambient temperature | Ambient Temp (DHT) | Measured |
| Humidity | Humidity (DHT) | Measured |
| Flue gas temperature | Assumed Flue Gas Temp | Simulated / Assumed |
| Oxygen | Assumed O₂ Concentration | Simulated / Assumed |
| CO₂ | CO₂ Concentration (MH-Z19C, ppm) | Measured |
| MQ gas sensor | MQ Gas Trend | Measured trend |
| Water outlet temperature | Water Outlet Temp (DS18B20) | Measured |
| Blowdown temperature | Blowdown Temp (DS18B20) | Measured |
| Flow rate | Blowdown Flow Rate | Measured |
| Turbidity | Turbidity | Measured |
| Solenoid valve | Valve Status | Controlled output |
| Blowdown heat loss | Blowdown Heat Loss | Calculated |
| Final efficiency | Estimated Boiler Efficiency | Calculated |

---

## 9. Important Assumptions

1. The prototype is a low-pressure university demonstration rig.
2. The prototype is not connected to a real industrial boiler.
3. Flue gas temperature is assumed because a flue gas thermocouple is not used.
4. Oxygen concentration is assumed because an O₂ sensor is not used.
5. Carbon monoxide is assumed because the MQ gas sensor is only used as a trend sensor.
6. Fuel moisture factor is assumed.
7. Hydrogen content of biomass fuel is assumed.
8. Fuel consumption rate is assumed.
9. Gross calorific value is assumed.
10. Feedwater/reference temperature is assumed unless an additional sensor is installed.
11. Blowdown flow rate is measured directly using the single flow sensor.
12. Blowdown temperature is measured directly using the blowdown DS18B20 probe.
13. Turbidity is used only as the control trigger, not as a direct efficiency loss term.
14. The 12 V solenoid valve is used only for low-pressure prototype blowdown control.
15. Real boiler implementation would require industrial-rated sensors, valves, safety interlocks, and qualified supervision.

---

## 10. Recommended Demonstration Method

1. Start the system with clean water.
2. Confirm low turbidity reading.
3. Confirm valve status is `CLOSED`.
4. Add a safe cloudy medium such as a few drops of milk in water.
5. Confirm turbidity increases on the dashboard.
6. When turbidity passes the trigger threshold, the relay activates and the solenoid valve opens.
7. Flow sensor measures blowdown flow.
8. Blowdown DS18B20 measures discharge temperature.
9. Dashboard calculates blowdown heat loss.
10. Valve closes when turbidity becomes safe, maximum time is reached, no flow is detected, or heat-loss limit is exceeded.
11. Flush the system with clean water after the demonstration.

---

## 11. Safety Notes

- Do not power the solenoid valve directly from the ESP32.
- Use a separate 12 V supply for the solenoid valve.
- Use the relay only as a switching interface.
- Keep sensor circuit boards dry.
- Keep the ESP32 dry.
- Do not use hot pressurized water.
- Do not use thick muddy water, washing powder, or soil through the flow sensor and solenoid valve.
- Use diluted milk-water or very weak cornflour-water only for demonstration.
- Flush the pipe, flow sensor, turbidity sensor area, and valve using clean water after testing.

---

## 12. Final Explanation for Viva / Demonstration

This prototype demonstrates an ESP32-based biomass boiler monitoring and adaptive blowdown control framework. The system measures available sensor data such as humidity, ambient temperature, CO₂, gas trend, water outlet temperature, blowdown temperature, turbidity, and blowdown flow rate. Unavailable boiler-specific parameters such as flue gas temperature, oxygen concentration, CO concentration, fuel moisture factor, hydrogen content, fuel consumption rate, and GCV are entered as assumed dashboard constants.

The dashboard uses these measured and assumed values to calculate simplified heat-loss indicators and estimated boiler efficiency. The turbidity sensor acts as the trigger for blowdown control. When turbidity rises above the set threshold, the ESP32 activates the relay and opens the 12 V normally closed solenoid valve. During valve opening, the system uses blowdown flow and blowdown temperature to estimate blowdown heat loss. This proves the monitoring, calculation, and control concept without requiring connection to an actual industrial boiler.

