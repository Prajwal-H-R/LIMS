import React, { useState, useMemo, useEffect } from "react";
import { createPortal } from "react-dom";
import {
  X,
  Activity,
  Gauge,
  Zap,
  Anchor,
  PlayCircle,
  Calculator,
  Info,
  CheckCircle,
  Table as TableIcon,
} from "lucide-react";

// ============================================================================
// SHARED BUDGET INTERFACE (Live values preview from UncertaintyBudgetPage)
// ============================================================================
export interface FormulaBudgetRow {
  id: number;
  step_percent: number;
  set_torque_ts: number;
  delta_s_un: number;
  delta_p: number;
  wmd: number;
  wr: number;
  wrep: number;
  wod: number;
  wint: number;
  wl: number;
  wre: number;
  combined_uncertainty: number;
  effective_dof: number;
  coverage_factor: number;
  expanded_uncertainty: number;
  expanded_un_nm: number | null;
  mean_measurement_error: number;
  max_device_error: number;
  cmc: number;
  cmc_of_reading: number;
  final_wl: number;
}

export type FormulaSectionId =
  | "ALL"
  | "REPEATABILITY"
  | "REPRODUCIBILITY"
  | "OUTPUT_DRIVE"
  | "DRIVE_INTERFACE"
  | "LOADING_POINT"
  | "UN_RESOLUTION"
  | "BUDGET";

interface UncertaintyFormulaModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialSection?: FormulaSectionId;
  initialFormulaId?: string | null;
  budgets?: FormulaBudgetRow[];
  decimalPlaces?: number;
}

// ============================================================================
// PURE HTML/CSS MATHEMATICAL TYPESETTING PRIMITIVES
// ============================================================================

const MV: React.FC<{
  v: React.ReactNode;
  sub?: React.ReactNode;
  sup?: React.ReactNode;
  upright?: boolean;
}> = ({ v, sub, sup, upright = false }) => (
  <span className="inline-flex items-baseline whitespace-nowrap">
    <span className={upright ? "font-semibold not-italic" : "italic font-serif"}>
      {v}
    </span>
    {sub !== undefined && (
      <sub className="text-[0.72em] leading-none ml-[1px] not-italic font-sans font-medium text-gray-700">
        {sub}
      </sub>
    )}
    {sup !== undefined && (
      <sup className="text-[0.72em] leading-none ml-[1px] not-italic font-sans font-semibold text-gray-800">
        {sup}
      </sup>
    )}
  </span>
);

const MBar: React.FC<{
  v: React.ReactNode;
  sub?: React.ReactNode;
  sup?: React.ReactNode;
}> = ({ v, sub, sup }) => (
  <span className="inline-flex items-baseline whitespace-nowrap">
    <span className="italic font-serif border-t-[1.5px] border-current leading-none pt-[1px]">
      {v}
    </span>
    {sub !== undefined && (
      <sub className="text-[0.72em] leading-none ml-[1px] not-italic font-sans font-medium text-gray-700">
        {sub}
      </sub>
    )}
    {sup !== undefined && (
      <sup className="text-[0.72em] leading-none ml-[1px] not-italic font-sans font-semibold text-gray-800">
        {sup}
      </sup>
    )}
  </span>
);

const MFrac: React.FC<{
  num: React.ReactNode;
  den: React.ReactNode;
}> = ({ num, den }) => (
  <span className="inline-flex flex-col items-center align-middle mx-1.5 leading-tight">
    <span className="px-1.5 pb-0.5 border-b-[1.5px] border-gray-800 text-center whitespace-nowrap">
      {num}
    </span>
    <span className="px-1.5 pt-0.5 text-center whitespace-nowrap">{den}</span>
  </span>
);

const MSqrt: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="inline-flex items-stretch align-middle mx-0.5">
    <span
      className="font-serif text-xl leading-none select-none flex items-center pr-[1px] text-gray-800"
      aria-hidden="true"
    >
      √
    </span>
    <span className="border-t-[1.5px] border-gray-800 pt-1 px-1.5 inline-flex items-center flex-wrap gap-y-1">
      {children}
    </span>
  </span>
);

const MAbs: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="inline-flex items-center px-0.5 whitespace-nowrap">
    <span className="font-light text-gray-700 mx-[1px]">|</span>
    {children}
    <span className="font-light text-gray-700 mx-[1px]">|</span>
  </span>
);

const MSum: React.FC<{ from?: React.ReactNode; to?: React.ReactNode }> = ({
  from,
  to,
}) => (
  <span className="inline-flex flex-col items-center align-middle mx-1 leading-none">
    {to && <span className="text-[0.62em] font-sans text-gray-600 mb-0.5">{to}</span>}
    <span className="text-xl font-serif leading-none">∑</span>
    {from && <span className="text-[0.62em] font-sans text-gray-600 mt-0.5">{from}</span>}
  </span>
);

const EquationBox: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="my-2.5 px-4 py-3 bg-[#f8fafc] border border-gray-200 rounded-xl overflow-x-auto">
    <div className="text-[15px] text-gray-900 font-serif flex items-center flex-wrap gap-x-1.5 gap-y-2 min-w-max">
      {children}
    </div>
  </div>
);

// ============================================================================
// USER-FRIENDLY FORMULA GUIDE DATA
// ============================================================================

interface FormulaEntry {
  id: string;
  stepOrder: string;
  section: Exclude<FormulaSectionId, "ALL">;
  title: string;
  symbolBadge: React.ReactNode;
  unit?: string;
  sourceLabel?: string;
  budgetKey?: keyof FormulaBudgetRow;
  equation: React.ReactNode;
  notes: React.ReactNode[];
  extraContent?: React.ReactNode;
  searchKeywords: string;
}

const SECTION_META: {
  id: FormulaSectionId;
  shortLabel: string;
  fullTitle: string;
  subtitle: string;
  icon: React.FC<{ className?: string }>;
}[] = [
  {
    id: "ALL",
    shortLabel: "All Sections",
    fullTitle: "Complete Calculation Guide",
    subtitle: "Step-by-step formulas across all calibration sections and the ISO 6789 Uncertainty Budget",
    icon: TableIcon,
  },
  {
    id: "REPEATABILITY",
    shortLabel: "A. Repeatability",
    fullTitle: "Section A — Repeatability (ISO 6789-1)",
    subtitle: "How Mean Reading, Standard Certificate Interpolation, Corrected Mean, and Deviation % are calculated",
    icon: Activity,
  },
  {
    id: "REPRODUCIBILITY",
    shortLabel: "B. Reproducibility",
    fullTitle: "Section B — Reproducibility",
    subtitle: "How Sequence I–IV Means and Reproducibility Error (brep) are calculated",
    icon: Gauge,
  },
  {
    id: "OUTPUT_DRIVE",
    shortLabel: "C. Output Drive",
    fullTitle: "Section C — Variation Due to Geometric Effect of Output Drive",
    subtitle: "Rotational positions 0°, 90°, 180°, and 270° (10 readings per position)",
    icon: Zap,
  },
  {
    id: "DRIVE_INTERFACE",
    shortLabel: "D. Drive Interface",
    fullTitle: "Section D — Variation Due to Geometric Effect of Drive Interface",
    subtitle: "Adapter/interface positions 0°, 90°, 180°, and 270° (10 readings per position)",
    icon: Anchor,
  },
  {
    id: "LOADING_POINT",
    shortLabel: "E. Loading Point",
    fullTitle: "Section E — Variation Due to Force Loading Point",
    subtitle: "Force application shift at −10 mm and +10 mm positions (10 readings per position)",
    icon: PlayCircle,
  },
  {
    id: "UN_RESOLUTION",
    shortLabel: "Error & Repeatability",
    fullTitle: "Measurement Error & Repeatability Standard Deviation",
    subtitle: "How Relative Measurement Error (as), Mean Error (ās), and Repeatability Variation (bre) are derived",
    icon: Info,
  },
  {
    id: "BUDGET",
    shortLabel: "Uncertainty Budget",
    fullTitle: "ISO 6789 Uncertainty Budget, Degrees of Freedom & CMC",
    subtitle: "How every column in the Uncertainty Budget table is calculated from your worksheet readings",
    icon: Calculator,
  },
];

const FORMULA_ENTRIES: FormulaEntry[] = [
  // ── SECTION A: REPEATABILITY ───────────────────────────────────────────────
  {
    id: "mean-xr",
    stepOrder: "Step A.1",
    section: "REPEATABILITY",
    title: "Mean Indicated Reading",
    symbolBadge: <MV v="X" sub="r" />,
    unit: "Nm",
    searchKeywords: "repeatability mean Xr S1 S2 S3 S4 S5 20 60 100",
    equation: (
      <>
        <MV v="X" sub="r" />
        <span>=</span>
        <MFrac
          num={
            <>
              <MV v="S" sub="1" /> + <MV v="S" sub="2" /> + <MV v="S" sub="3" /> +{" "}
              <MV v="S" sub="4" /> + <MV v="S" sub="5" />
            </>
          }
          den="5"
        />
      </>
    ),
    notes: [
      "Average of the 5 master standard readings (S₁ to S₅) taken at each calibration step (20%, 60%, 100%, and optional 40% / 80% steps).",
    ],
  },
  {
    id: "interpolation-corr-std",
    stepOrder: "Step A.2",
    section: "REPEATABILITY",
    title: "Linear Interpolation (Corrected Standard Error)",
    symbolBadge: (
      <span>
        Corr. Std (<MV v="y" />)
      </span>
    ),
    unit: "Nm",
    sourceLabel: "Interpolation Ranges",
    searchKeywords: "interpolation corrected standard error x1 x2 y1 y2",
    equation: (
      <>
        <MV v="y" />
        <span>=</span>
        <MV v="y" sub="1" />
        <span>+</span>
        <span>
          (<MV v="x" /> − <MV v="x" sub="1" />)
        </span>
        <MFrac
          num={
            <>
              (<MV v="y" sub="2" /> − <MV v="y" sub="1" />)
            </>
          }
          den={
            <>
              (<MV v="x" sub="2" /> − <MV v="x" sub="1" />)
            </>
          }
        />
        <span className="mx-3 text-gray-300">|</span>
        <span className="font-sans text-xs font-semibold text-gray-700">
          Interpolation Error =
        </span>
        <MAbs>
          <MV v="y" />
        </MAbs>
      </>
    ),
    notes: [
      "Finds the lower (x₁) and upper (x₂) reference torque points between which Mean Xr lies, then interpolates between their certificate errors (y₁ and y₂).",
    ],
    extraContent: (
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs bg-white border border-gray-200 rounded-lg p-3">
        <div>
          <span className="font-serif italic font-bold text-blue-900">x</span> : Mean{" "}
          <MV v="X" sub="r" /> to interpolate
        </div>
        <div>
          <MV v="x" sub="1" /> : Lower reference torque
        </div>
        <div>
          <MV v="x" sub="2" /> : Higher reference torque
        </div>
        <div>
          <MV v="y" sub="1" /> : Error at lower torque
        </div>
        <div>
          <MV v="y" sub="2" /> : Error at higher torque
        </div>
        <div>
          <span className="font-serif italic font-bold text-blue-900">y</span> : Interpolated error
        </div>
      </div>
    ),
  },
  {
    id: "corrected-mean",
    stepOrder: "Step A.3",
    section: "REPEATABILITY",
    title: "Corrected Mean",
    symbolBadge: <MBar v="X" sub="r,corr" />,
    unit: "Nm",
    searchKeywords: "corrected mean Xr interpolated error",
    equation: (
      <>
        <span className="font-sans font-semibold text-sm">Corrected Mean</span>
        <span>=</span>
        <MV v="X" sub="r" />
        <span>−</span>
        <span className="font-sans text-sm">Corr. Std (</span>
        <MV v="y" />
        <span className="font-sans text-sm">)</span>
      </>
    ),
    notes: [
      "Adjusts Mean Xr using the interpolated master standard error (y) to obtain the true Corrected Mean torque.",
    ],
  },
  {
    id: "deviation-pct",
    stepOrder: "Step A.4",
    section: "REPEATABILITY",
    title: "Deviation in Percentage (Dev %)",
    symbolBadge: (
      <span>
        Dev % (<MV v="T" sub="s" />)
      </span>
    ),
    unit: "%",
    searchKeywords: "deviation percentage corrected mean set torque Ts tolerance",
    equation: (
      <>
        <span className="font-sans font-semibold text-sm">Deviation (%)</span>
        <span>=</span>
        <MFrac
          num={
            <>
              (<span className="font-sans text-sm">Corrected Mean</span> −{" "}
              <MV v="T" sub="s" />) × 100
            </>
          }
          den={<MV v="T" sub="s" />}
        />
      </>
    ),
    notes: [
      "Percentage difference between the Corrected Mean and Set Torque (Ts), checked against the permissible device tolerance (e.g., ±4%).",
    ],
  },

  // ── SECTION B: REPRODUCIBILITY ─────────────────────────────────────────────
  {
    id: "seq-mean",
    stepOrder: "Step B.1",
    section: "REPRODUCIBILITY",
    title: "Sequence Mean",
    symbolBadge: <MBar v="X" sub="r,seq" />,
    unit: "Nm",
    searchKeywords: "sequence mean Xr reproducibility I II III IV",
    equation: (
      <>
        <MBar v="X" sub="r,seq" />
        <span>=</span>
        <MFrac
          num={
            <>
              <MV v="R" sub="1" /> + <MV v="R" sub="2" /> + <MV v="R" sub="3" /> +{" "}
              <MV v="R" sub="4" /> + <MV v="R" sub="5" />
            </>
          }
          den="5"
        />
        <span className="ml-2 text-xs font-sans text-gray-500">
          (for Seq I, II, III, IV)
        </span>
      </>
    ),
    notes: [
      "Average of the 5 indicated readings recorded in each of Sequence I, Sequence II, Sequence III, and Sequence IV.",
    ],
  },
  {
    id: "brep-error",
    stepOrder: "Step B.2",
    section: "REPRODUCIBILITY",
    title: "Error Due to Reproducibility",
    symbolBadge: <MV v="b" sub="rep" />,
    unit: "Nm",
    sourceLabel: "Section B Worksheet",
    searchKeywords: "error due to reproducibility brep max min sequence mean",
    equation: (
      <>
        <MV v="b" sub="rep" />
        <span>=</span>
        <span className="font-sans font-semibold text-sm">MAX</span>(
        <MBar v="X" sub="r,I..IV" />)
        <span>−</span>
        <span className="font-sans font-semibold text-sm">MIN</span>(
        <MBar v="X" sub="r,I..IV" />)
      </>
    ),
    notes: [
      "Difference between the highest and lowest Sequence Mean across the 4 measurement sequences.",
    ],
  },

  // ── SECTION C: OUTPUT DRIVE ────────────────────────────────────────────────
  {
    id: "output-drive-mean",
    stepOrder: "Step C.1",
    section: "OUTPUT_DRIVE",
    title: "Output Drive Position Mean",
    symbolBadge: <MBar v="X" sub="pos" />,
    unit: "Nm",
    searchKeywords: "output drive position mean 0 90 180 270",
    equation: (
      <>
        <MBar v="X" sub="pos" />
        <span>=</span>
        <MFrac num="1" den="10" />
        <MSum from="i = 1" to="10" />
        <MV v="R" sub="i,pos" />
        <span className="ml-2 text-xs font-sans text-gray-500">
          (for 0°, 90°, 180°, 270°)
        </span>
      </>
    ),
    notes: [
      "Average of the 10 indicated readings taken at each output drive rotational position (0°, 90°, 180°, and 270°).",
    ],
  },
  {
    id: "bout-error",
    stepOrder: "Step C.2",
    section: "OUTPUT_DRIVE",
    title: "Error Due to Output Drive",
    symbolBadge: <MV v="b" sub="out" />,
    unit: "Nm",
    sourceLabel: "Section C Worksheet",
    searchKeywords: "error due to output drive bout geometric effect",
    equation: (
      <>
        <MV v="b" sub="out" />
        <span>=</span>
        <span className="font-sans font-semibold text-sm">MAX</span>(
        <MBar v="X" sub="0°, 90°, 180°, 270°" />)
        <span>−</span>
        <span className="font-sans font-semibold text-sm">MIN</span>(
        <MBar v="X" sub="0°, 90°, 180°, 270°" />)
      </>
    ),
    notes: [
      "Spread between the highest and lowest position mean across all four output drive angles.",
    ],
  },

  // ── SECTION D: DRIVE INTERFACE ─────────────────────────────────────────────
  {
    id: "interface-mean",
    stepOrder: "Step D.1",
    section: "DRIVE_INTERFACE",
    title: "Drive Interface Position Mean",
    symbolBadge: <MBar v="X" sub="pos" />,
    unit: "Nm",
    searchKeywords: "drive interface position mean 0 90 180 270",
    equation: (
      <>
        <MBar v="X" sub="pos" />
        <span>=</span>
        <MFrac num="1" den="10" />
        <MSum from="i = 1" to="10" />
        <MV v="R" sub="i,pos" />
        <span className="ml-2 text-xs font-sans text-gray-500">
          (for 0°, 90°, 180°, 270°)
        </span>
      </>
    ),
    notes: [
      "Average of the 10 indicated readings taken at each drive interface / adapter rotational angle (0°, 90°, 180°, and 270°).",
    ],
  },
  {
    id: "bint-error",
    stepOrder: "Step D.2",
    section: "DRIVE_INTERFACE",
    title: "Error Due to Drive Interface",
    symbolBadge: <MV v="b" sub="int" />,
    unit: "Nm",
    sourceLabel: "Section D Worksheet",
    searchKeywords: "error due to drive interface bint geometric effect",
    equation: (
      <>
        <MV v="b" sub="int" />
        <span>=</span>
        <span className="font-sans font-semibold text-sm">MAX</span>(
        <MBar v="X" sub="0°, 90°, 180°, 270°" />)
        <span>−</span>
        <span className="font-sans font-semibold text-sm">MIN</span>(
        <MBar v="X" sub="0°, 90°, 180°, 270°" />)
      </>
    ),
    notes: [
      "Spread between the highest and lowest position mean across the four drive interface angles.",
    ],
  },

  // ── SECTION E: LOADING POINT ───────────────────────────────────────────────
  {
    id: "loading-point-mean",
    stepOrder: "Step E.1",
    section: "LOADING_POINT",
    title: "Loading Point Position Mean",
    symbolBadge: <MBar v="X" sub="±10mm" />,
    unit: "Nm",
    searchKeywords: "loading point position mean -10mm +10mm",
    equation: (
      <>
        <MBar v="X" sub="pos" />
        <span>=</span>
        <MFrac num="1" den="10" />
        <MSum from="i = 1" to="10" />
        <MV v="R" sub="i,pos" />
        <span className="ml-2 text-xs font-sans text-gray-500">
          (for −10 mm and +10 mm)
        </span>
      </>
    ),
    notes: [
      "Average of the 10 indicated readings recorded with the force loading point shifted to −10 mm and +10 mm.",
    ],
  },
  {
    id: "bl-error",
    stepOrder: "Step E.2",
    section: "LOADING_POINT",
    title: "Error Due to Force Loading Point",
    symbolBadge: <MV v="b" sub="l" />,
    unit: "Nm",
    sourceLabel: "Section E Worksheet",
    searchKeywords: "error due to loading point bl -10mm +10mm",
    equation: (
      <>
        <MV v="b" sub="l" />
        <span>=</span>
        <span className="font-sans font-semibold text-sm">MAX</span>(
        <MBar v="X" sub="−10mm" />, <MBar v="X" sub="+10mm" />)
        <span>−</span>
        <span className="font-sans font-semibold text-sm">MIN</span>(
        <MBar v="X" sub="−10mm" />, <MBar v="X" sub="+10mm" />)
      </>
    ),
    notes: [
      "Difference between the mean torque readings at the −10 mm and +10 mm loading positions.",
    ],
  },

  // ── MEASUREMENT ERROR & REPEATABILITY VARIATION ────────────────────────────
  {
    id: "measurement-error",
    stepOrder: "Error 1",
    section: "UN_RESOLUTION",
    title: "Measurement Error & Relative Measurement Error",
    symbolBadge: <MV v="a" sub="s" />,
    unit: "Nm & %",
    searchKeywords: "measurement error target value Xa reference value Xr relative error as",
    equation: (
      <>
        <span className="font-sans font-semibold text-sm">Measurement Error</span>
        <span>=</span>
        <MV v="X" sub="a" /> − <MV v="X" sub="r" />
        <span className="mx-3 text-gray-300">|</span>
        <MV v="a" sub="s" />
        <span>=</span>
        <MFrac
          num={
            <>
              (<MV v="X" sub="a" /> − <MV v="X" sub="r" />) × 100
            </>
          }
          den={<MV v="X" sub="r" />}
        />
      </>
    ),
    notes: [
      "Xa is the Target Value (Set Torque Ts) and Xr is each Reference Value; as expresses the error as a percentage of Xr.",
    ],
  },
  {
    id: "mean-relative-error",
    stepOrder: "Error 2",
    section: "UN_RESOLUTION",
    title: "Mean Reference Value & Mean Relative Measurement Error",
    symbolBadge: <MBar v="a" sub="s" />,
    unit: "%",
    searchKeywords: "mean relative measurement error as bar Xr",
    equation: (
      <>
        <MBar v="X" sub="r" />
        <span>=</span>
        <MFrac
          num={
            <>
              <MSum from="i = 1" to="n" /> <MV v="X" sub="r,i" />
            </>
          }
          den={<MV v="n" />}
        />
        <span className="mx-3 text-gray-300">|</span>
        <MBar v="a" sub="s" />
        <span>=</span>
        <MFrac
          num={
            <>
              <MSum from="i = 1" to="n" /> <MV v="a" sub="s,i" />
            </>
          }
          den={<MV v="n" />}
        />
      </>
    ),
    notes: [
      "Average reference value (X̄r) and average relative measurement error (ās) across all n = 5 readings for each torque step.",
    ],
  },
  {
    id: "repeatability-std-dev",
    stepOrder: "Error 3",
    section: "UN_RESOLUTION",
    title: "Deviation & Repeatability Standard Deviation",
    symbolBadge: <MV v="b" sub="re" />,
    unit: "Nm",
    searchKeywords: "deviation standard deviation variation repeatability bre n-1",
    equation: (
      <>
        <span className="font-sans text-sm font-semibold">Deviation</span>
        <span>=</span>
        <MV v="X" sub="r" /> − <MBar v="X" sub="r" />
        <span className="mx-3 text-gray-300">|</span>
        <MV v="b" sub="re" />
        <span>=</span>
        <MSqrt>
          <MFrac
            num={
              <>
                <MSum /> (<MV v="X" sub="r" /> − <MBar v="X" sub="r" />
                <span className="not-italic">
                  )<sup>2</sup>
                </span>
              </>
            }
            den={
              <>
                <MV v="n" /> − 1
              </>
            }
          />
        </MSqrt>
      </>
    ),
    notes: [
      "Sample standard deviation of the 5 repeatability readings around the Corrected Mean (with n − 1 = 4 degrees of freedom).",
    ],
  },

  // ── ISO 6789 UNCERTAINTY BUDGET TABLE COLUMNS ──────────────────────────────
  {
    id: "delta-s-un",
    stepOrder: "Column 2",
    section: "BUDGET",
    title: "Uncertainty of Pressure Gauge",
    symbolBadge: (
      <span>
        δ<MV v="S" sub="un" />
      </span>
    ),
    unit: "%",
    sourceLabel: "Pressure Gauge Master (Un-PG)",
    budgetKey: "delta_s_un",
    searchKeywords: "delta S un pressure gauge uncertainty Ts Ps",
    equation: (
      <>
        <span>δ</span>
        <MV v="S" sub="un" />
        <span>=</span>
        <MFrac
          num={
            <>
              <span className="inline-flex items-center">
                (
                <MFrac num={<MV v="U" sub="pg%" />} den="2" />
                )
              </span>
              <span>×</span>
              <span className="inline-flex items-center">
                (
                <MFrac
                  num={<MV v="T" sub="s,100" />}
                  den={<MV v="P" sub="s,100" />}
                />
                )
              </span>
            </>
          }
          den={<MV v="T" sub="s,x" />}
        />
      </>
    ),
    notes: [
      "Converts the pressure gauge master uncertainty (Upg%) into relative torque uncertainty at Set Torque Ts,x using the full-scale torque-to-pressure ratio (Ts,100 / Ps,100).",
    ],
  },
  {
    id: "delta-p",
    stepOrder: "Column 3",
    section: "BUDGET",
    title: "Resolution of Input Pressure",
    symbolBadge: (
      <span>
        δ<MV v="P" /> <span className="text-[11px] font-sans font-normal">Resolution</span>
      </span>
    ),
    unit: "%",
    budgetKey: "delta_p",
    searchKeywords: "delta P resolution input pressure sqrt 3",
    equation: (
      <>
        <span>δ</span>
        <MV v="P" />
        <span>=</span>
        <span className="inline-flex items-center">
          [
          <MFrac
            num={<MV v="P" sub="s,100" />}
            den={
              <>
                10 × <MSqrt>3</MSqrt>
              </>
            }
          />
          ]
        </span>
        <span>×</span>
        <span className="inline-flex items-center">
          [
          <MFrac
            num={<MV v="T" sub="s,100" />}
            den={<MV v="P" sub="s,100" />}
          />
          ]
        </span>
        <span>×</span>
        <span className="inline-flex items-center">
          [
          <MFrac num="100" den={<MV v="T" sub="s,x" />} />]
        </span>
      </>
    ),
    notes: [
      "Type B rectangular distribution contribution from the finite resolution of input hydraulic pressure at each Set Torque step Ts,x.",
    ],
  },
  {
    id: "wmd",
    stepOrder: "Column 4",
    section: "BUDGET",
    title: "Master Standard Uncertainty",
    symbolBadge: <MV v="W" sub="md" />,
    unit: "%",
    sourceLabel: "Interpolation Ranges",
    budgetKey: "wmd",
    searchKeywords: "Wmd standard uncertainty interpolation reference",
    equation: (
      <>
        <MV v="W" sub="md" />
        <span>=</span>
        <MFrac num={<MV v="U" sub="std%" />} den="2" />
      </>
    ),
    notes: [
      "Divides the reference standard expanded uncertainty percentage (Ustd%) for the corresponding Set Torque by coverage factor 2.",
    ],
  },
  {
    id: "wr",
    stepOrder: "Column 5",
    section: "BUDGET",
    title: "Resolution of Device Under Calibration (DUC)",
    symbolBadge: <MV v="W" sub="r" />,
    unit: "%",
    sourceLabel: "Pressure Gauge Resolution",
    budgetKey: "wr",
    searchKeywords: "Wr resolution of DUC pressure gauge sqrt 3 corrected mean",
    equation: (
      <>
        <MV v="W" sub="r" />
        <span>=</span>
        <span className="inline-flex items-center">
          [
          <MFrac
            num={
              <>
                <MV v="r" sub="pg" /> × 0.5
              </>
            }
            den={<MSqrt>3</MSqrt>}
          />
          ]
        </span>
        <span>×</span>
        <span className="inline-flex items-center">
          [
          <MFrac num="100" den={<MBar v="X" sub="r,corr" />} />]
        </span>
      </>
    ),
    notes: [
      "Half-step resolution of the pressure gauge (rpg × 0.5) divided by √3 (rectangular distribution), expressed as a percentage of Corrected Mean.",
    ],
  },
  {
    id: "wrep",
    stepOrder: "Column 6",
    section: "BUDGET",
    title: "Reproducibility Uncertainty Component",
    symbolBadge: <MV v="W" sub="rep" />,
    unit: "%",
    sourceLabel: "From Section B (brep)",
    budgetKey: "wrep",
    searchKeywords: "Wrep reproducibility uncertainty brep sqrt 3",
    equation: (
      <>
        <MV v="W" sub="rep" />
        <span>=</span>
        <span className="inline-flex items-center">
          [
          <MFrac
            num={
              <>
                <MV v="b" sub="rep" /> × 0.5
              </>
            }
            den={<MSqrt>3</MSqrt>}
          />
          ]
        </span>
        <span>×</span>
        <span className="inline-flex items-center">
          [
          <MFrac num="100" den={<MBar v="X" sub="r,corr" />} />]
        </span>
      </>
    ),
    notes: [
      "Converts Reproducibility Error brep (Nm) from Section B into a relative standard uncertainty (%) using a rectangular distribution.",
    ],
  },
  {
    id: "wod",
    stepOrder: "Column 7",
    section: "BUDGET",
    title: "Output Drive Uncertainty Component",
    symbolBadge: <MV v="W" sub="od" />,
    unit: "%",
    sourceLabel: "From Section C (bout)",
    budgetKey: "wod",
    searchKeywords: "Wod output drive uncertainty bout sqrt 3",
    equation: (
      <>
        <MV v="W" sub="od" />
        <span>=</span>
        <span className="inline-flex items-center">
          [
          <MFrac
            num={
              <>
                <MV v="b" sub="out" /> × 0.5
              </>
            }
            den={<MSqrt>3</MSqrt>}
          />
          ]
        </span>
        <span>×</span>
        <span className="inline-flex items-center">
          [
          <MFrac num="100" den={<MBar v="X" sub="r,corr" />} />]
        </span>
      </>
    ),
    notes: [
      "Converts Output Drive Variation bout (Nm) from Section C into a relative standard uncertainty (%).",
    ],
  },
  {
    id: "wint",
    stepOrder: "Column 8",
    section: "BUDGET",
    title: "Drive Interface Uncertainty Component",
    symbolBadge: <MV v="W" sub="int" />,
    unit: "%",
    sourceLabel: "From Section D (bint)",
    budgetKey: "wint",
    searchKeywords: "Wint drive interface uncertainty bint sqrt 3",
    equation: (
      <>
        <MV v="W" sub="int" />
        <span>=</span>
        <span className="inline-flex items-center">
          [
          <MFrac
            num={
              <>
                <MV v="b" sub="int" /> × 0.5
              </>
            }
            den={<MSqrt>3</MSqrt>}
          />
          ]
        </span>
        <span>×</span>
        <span className="inline-flex items-center">
          [
          <MFrac num="100" den={<MBar v="X" sub="r,corr" />} />]
        </span>
      </>
    ),
    notes: [
      "Converts Drive Interface Variation bint (Nm) from Section D into a relative standard uncertainty (%).",
    ],
  },
  {
    id: "wl",
    stepOrder: "Column 9",
    section: "BUDGET",
    title: "Force Loading Point Uncertainty Component",
    symbolBadge: <MV v="W" sub="l" />,
    unit: "%",
    sourceLabel: "From Section E (bl)",
    budgetKey: "wl",
    searchKeywords: "Wl loading point uncertainty bl sqrt 3",
    equation: (
      <>
        <MV v="W" sub="l" />
        <span>=</span>
        <span className="inline-flex items-center">
          [
          <MFrac
            num={
              <>
                <MV v="b" sub="l" /> × 0.5
              </>
            }
            den={<MSqrt>3</MSqrt>}
          />
          ]
        </span>
        <span>×</span>
        <span className="inline-flex items-center">
          [
          <MFrac num="100" den={<MBar v="X" sub="r,corr" />} />]
        </span>
      </>
    ),
    notes: [
      "Converts Force Loading Point Variation bl (Nm) from Section E into a relative standard uncertainty (%).",
    ],
  },
  {
    id: "wre",
    stepOrder: "Column 10",
    section: "BUDGET",
    title: "Type A Repeatability Uncertainty",
    symbolBadge: (
      <span>
        <MV v="b" sub="rep" /> (<MV v="W" sub="re" />)
      </span>
    ),
    unit: "%",
    sourceLabel: "From Section A Readings",
    budgetKey: "wre",
    searchKeywords: "Wre brep type A repeatability sqrt 5",
    equation: (
      <>
        <MV v="W" sub="re" />
        <span>=</span>
        <span className="inline-flex items-center">
          [
          <MFrac num={<MV v="b" sub="re" />} den={<MSqrt>5</MSqrt>} />]
        </span>
        <span>×</span>
        <span className="inline-flex items-center">
          [
          <MFrac num="100" den={<MBar v="X" sub="r,corr" />} />]
        </span>
      </>
    ),
    notes: [
      "Type A standard uncertainty of the mean of 5 repeatability readings, dividing repeatability standard deviation bre by √5.",
    ],
  },
  {
    id: "combined-w",
    stepOrder: "Column 11",
    section: "BUDGET",
    title: "Combined Standard Uncertainty",
    symbolBadge: <MV v="W" />,
    unit: "%",
    budgetKey: "combined_uncertainty",
    searchKeywords: "W combined standard uncertainty root sum of squares quadrature",
    equation: (
      <>
        <MV v="W" />
        <span>=</span>
        <MSqrt>
          <span>
            (<MV v="W" sub="re" />)<sup>2</sup>
          </span>
          <span>+</span>
          <span>
            (2 · <MV v="W" sub="r" />)<sup>2</sup>
          </span>
          <span>+</span>
          <span>
            (<MV v="W" sub="rep" />)<sup>2</sup>
          </span>
          <span>+</span>
          <span>
            (<MV v="W" sub="od" />)<sup>2</sup>
          </span>
          <span>+</span>
          <span>
            (δ<MV v="S" sub="un" />)<sup>2</sup>
          </span>
          <span>+</span>
          <span>
            (δ<MV v="P" />)<sup>2</sup>
          </span>
          <span>+</span>
          <span>
            (<MV v="W" sub="int" />)<sup>2</sup>
          </span>
          <span>+</span>
          <span>
            (<MV v="W" sub="md" />)<sup>2</sup>
          </span>
          <span>+</span>
          <span>
            (<MV v="W" sub="l" />)<sup>2</sup>
          </span>
        </MSqrt>
      </>
    ),
    notes: [
      "Root-sum-of-squares combination of all Type A and Type B uncertainty components at each Set Torque step (with resolution Wr counted twice for zero and load indication).",
    ],
  },
  {
    id: "veff",
    stepOrder: "Column 12",
    section: "BUDGET",
    title: "Effective Degrees of Freedom",
    symbolBadge: <MV v="ν" sub="eff" />,
    budgetKey: "effective_dof",
    searchKeywords: "Veff effective degree of freedom welch satterthwaite W^4 Wre^4",
    equation: (
      <>
        <MV v="ν" sub="eff" />
        <span>=</span>
        <MFrac
          num={
            <>
              <MV v="W" sup="4" /> × 4
            </>
          }
          den={<MV v="W" sub="re" sup="4" />}
        />
      </>
    ),
    notes: [
      "Welch–Satterthwaite formula with ν = 4 (from n − 1 = 5 − 1 Type A readings) while Type B components have infinite degrees of freedom.",
    ],
  },
  {
    id: "coverage-k",
    stepOrder: "Column 13",
    section: "BUDGET",
    title: "Coverage Factor",
    symbolBadge: <MV v="k" />,
    sourceLabel: "Student's t-Table (95.45%)",
    budgetKey: "coverage_factor",
    searchKeywords: "coverage factor k student t table 95.45 alpha 0.0455 integer part",
    equation: (
      <>
        <MV v="k" />
        <span>=</span>
        <MV v="t" sub="95.45%" />
        <span>
          (⌊<MV v="ν" sub="eff" />⌋)
        </span>
        <span className="ml-2 text-xs font-sans text-gray-500">
          (95.45% confidence, α = 0.0455)
        </span>
      </>
    ),
    notes: [
      "Uses the integer part of νeff (for example, νeff = 9.0070 → 9) to look up the corresponding Student's t coverage factor k at 95.45% confidence.",
    ],
  },
  {
    id: "expanded-u",
    stepOrder: "Columns 14 & 15",
    section: "BUDGET",
    title: "Expanded Uncertainty (% and Nm)",
    symbolBadge: (
      <span>
        % &amp; <MV v="U" />
      </span>
    ),
    unit: "% & Nm",
    budgetKey: "expanded_uncertainty",
    searchKeywords: "U expanded uncertainty W * k percentage Nm",
    equation: (
      <>
        <MV v="U" />
        <span className="font-sans text-xs">(%)</span>
        <span>=</span>
        <MV v="W" /> × <MV v="k" />
        <span className="mx-3 text-gray-300">|</span>
        <MV v="U" />
        <span className="font-sans text-xs">(Nm)</span>
        <span>=</span>
        <MFrac
          num={
            <>
              <MV v="U" />
              <span className="font-sans text-xs">(%)</span> × <MV v="T" sub="s" />
            </>
          }
          den="100"
        />
      </>
    ),
    notes: [
      "Multiplies Combined Standard Uncertainty W by coverage factor k to express Expanded Uncertainty in both percentage (%) and Newton-meters (Nm).",
    ],
  },
  {
    id: "errors-as-bep",
    stepOrder: "Columns 16 & 17",
    section: "BUDGET",
    title: "Mean Value of Error & Maximum Permissible Device Error",
    symbolBadge: (
      <span>
        <MAbs>
          <MBar v="a" sub="s" />
        </MAbs>{" "}
        &amp;{" "}
        <MAbs>
          <MV v="b" sub="ep" />
        </MAbs>
      </span>
    ),
    unit: "%",
    sourceLabel: "Max Measurement Error Reference",
    budgetKey: "mean_measurement_error",
    searchKeywords: "mean measurement error as max device error bep",
    equation: (
      <>
        <span className="font-sans text-sm font-semibold">Mean Error</span>
        <span>=</span>
        <MAbs>
          <MBar v="a" sub="s" />
        </MAbs>
        <span className="mx-3 text-gray-300">|</span>
        <span className="font-sans text-sm font-semibold">Max Error</span>
        <span>=</span>
        <MAbs>
          <MV v="b" sub="ep" />
        </MAbs>
      </>
    ),
    notes: [
      "|ās| is the absolute mean relative measurement error from repeatability readings; |bep| is the maximum permissible measurement error for the device class.",
    ],
  },
  {
    id: "cmc",
    stepOrder: "Columns 18 – 20",
    section: "BUDGET",
    title: "Calibration & Measurement Capability (CMC, Absolute & Reading)",
    symbolBadge: (
      <span>
        CMC &amp; CMC<sub>(rdg)</sub>
      </span>
    ),
    unit: "Nm & %",
    sourceLabel: "Hydraulic CMC Scope",
    budgetKey: "cmc_of_reading",
    searchKeywords: "CMC calibration capability absolute reading",
    equation: (
      <>
        <span className="font-sans font-semibold text-sm">CMC</span>
        <span>=</span>
        <span className="inline-flex items-center">
          (
          <MFrac
            num={<span className="font-sans text-xs font-semibold">Std CMC</span>}
            den="100"
          />
          )
        </span>
        <span>×</span>
        <MV v="T" sub="s" />
        <span className="mx-2.5 text-gray-300">|</span>
        <span className="font-sans font-semibold text-sm">
          CMC<sub>(abs)</sub>
        </span>
        <span>=</span>
        <MAbs>
          <span className="font-sans text-sm">CMC</span>
        </MAbs>
        <span className="mx-2.5 text-gray-300">|</span>
        <span className="font-sans font-semibold text-sm">
          CMC<sub>(rdg)</sub> (%)
        </span>
        <span>=</span>
        <MFrac
          num={<span className="font-sans text-xs font-semibold">CMC</span>}
          den={<MV v="T" sub="s" />}
        />
        <span>× 100</span>
      </>
    ),
    notes: [
      "Computes laboratory Calibration & Measurement Capability in Nm, its absolute magnitude |CMC|, and percentage of reading.",
    ],
  },
  {
    id: "final-wl",
    stepOrder: "Column 21",
    section: "BUDGET",
    title: "Final Calibration Uncertainty / Decision Value",
    symbolBadge: (
      <span>
        Final (<MV v="W" sup="l" />)
      </span>
    ),
    unit: "%",
    budgetKey: "final_wl",
    searchKeywords: "final Wl decision value bep as max expanded uncertainty cmc of rdg",
    equation: (
      <>
        <MV v="W" sup="l" />
        <span>=</span>
        <MAbs>
          <MV v="b" sub="ep" />
        </MAbs>
        <span>+</span>
        <MAbs>
          <MBar v="a" sub="s" />
        </MAbs>
        <span>+</span>
        <span className="font-sans font-semibold text-sm">MAX</span>
        <span>
          (
          <MV v="U" />
          <span className="font-sans text-xs">(%)</span>,{" "}
          <span className="font-sans text-sm">
            CMC<sub>(rdg)</sub>(%)
          </span>
          )
        </span>
      </>
    ),
    notes: [
      "Final uncertainty budget decision value combining maximum device error |bep|, mean measurement error |ās|, and the larger of Expanded Uncertainty U (%) or CMC of reading (%).",
    ],
  },
];

// ============================================================================
// MAIN MODAL COMPONENT — THEMED TO MATCH NEXTAGE ENGINEER PORTAL
// ============================================================================

const UncertaintyFormulaModal: React.FC<UncertaintyFormulaModalProps> = ({
  isOpen,
  onClose,
  initialSection = "ALL",
  initialFormulaId = null,
  budgets = [],
  decimalPlaces = 4,
}) => {
  const [activeSection, setActiveSection] =
    useState<FormulaSectionId>(initialSection);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStepIdx, setSelectedStepIdx] = useState<number>(0);

  useEffect(() => {
    if (isOpen) {
      setActiveSection(initialSection);
      setSearchQuery("");
      if (initialFormulaId) {
        setTimeout(() => {
          const el = document.getElementById(`formula-card-${initialFormulaId}`);
          el?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 120);
      }
    }
  }, [isOpen, initialSection, initialFormulaId]);

  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen, onClose]);

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const targetSections = SECTION_META.filter((s) =>
      activeSection === "ALL" ? s.id !== "ALL" : s.id === activeSection
    );

    return targetSections
      .map((sec) => {
        const items = FORMULA_ENTRIES.filter((entry) => {
          if (entry.section !== sec.id) return false;
          if (!q) return true;
          return (
            entry.title.toLowerCase().includes(q) ||
            entry.stepOrder.toLowerCase().includes(q) ||
            entry.searchKeywords.toLowerCase().includes(q) ||
            (entry.sourceLabel || "").toLowerCase().includes(q)
          );
        });
        return { section: sec, items };
      })
      .filter((group) => group.items.length > 0);
  }, [activeSection, searchQuery]);

  if (!isOpen) return null;

  const activeBudgetRow =
    budgets.length > 0
      ? budgets[Math.min(selectedStepIdx, budgets.length - 1)]
      : null;

  const fmtVal = (val: number | null | undefined, decimals = decimalPlaces) => {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
    return Number(val).toFixed(decimals);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 bg-gray-900/50 backdrop-blur-sm font-sans"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ── NEXTAGE ROYAL-BLUE HEADER BAR ────────────────────────────────── */}
        <div className="px-6 py-4 bg-gradient-to-r from-[#1d4ed8] via-[#2563eb] to-[#1e40af] text-white flex items-center justify-between gap-4 shrink-0">
          <div className="px-6 py-4 bg-blue-600 text-white flex items-center justify-between gap-4 shrink-0 w-full">

  <div className="flex items-center gap-3.5 min-w-0">

    <div className="h-10 w-10 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0 font-serif italic font-bold text-lg shadow-sm">
      ƒ(x)
    </div>

    <div className="min-w-0">
      <h2 className="text-lg sm:text-xl font-bold tracking-tight text-white">
        HTW Calculation Guide
      </h2>

      <p className="text-xs sm:text-sm text-blue-100 truncate">
        How each calibration section in Hydraulic Torque Wrench is calculated
      </p>
    </div>

  </div>
</div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors shrink-0"
            title="Close Guide (Esc)"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* ── SECTION FILTER TABS & SEARCH BAR ────────────────────────────── */}
        <div className="px-6 py-3.5 bg-white border-b border-gray-200 flex flex-col gap-3 shrink-0">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            {/* Section Pills matching EngineerPortal active blue button */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0">
              {SECTION_META.map((sec) => {
                const Icon = sec.icon;
                const isSelected = activeSection === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => setActiveSection(sec.id)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-all border ${
                      isSelected
                        ? "bg-blue-600 text-white border-blue-600 shadow-sm"
                        : "bg-gray-50 text-gray-600 border-gray-200 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {sec.shortLabel}
                  </button>
                );
              })}
            </div>

            {/* Search Input */}
            <div className="relative w-full lg:w-64 shrink-0">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search symbol or parameter..."
                className="w-full pl-3.5 pr-8 py-2 text-xs bg-gray-50 border border-gray-200 rounded-lg text-gray-800 placeholder-gray-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Live Step Value Selector */}
          {budgets.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-gray-100 text-xs">
              <div className="flex items-center gap-2 text-gray-600">
                <CheckCircle className="h-4 w-4 text-blue-600 shrink-0" />
                <span className="font-semibold text-gray-800">
                  Current Report Values:
                </span>
                <span className="text-gray-500 hidden sm:inline">
                  Switch Set Torque step to view its calculated result next to each formula
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {budgets.map((b, idx) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setSelectedStepIdx(idx)}
                    className={`px-3 py-1 rounded-lg font-semibold text-xs border transition-colors ${
                      idx === selectedStepIdx
                        ? "bg-blue-50 text-blue-700 border-blue-300 shadow-sm"
                        : "bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100"
                    }`}
                  >
                    {b.step_percent ? `${b.step_percent}% · ` : ""}
                    T<sub>s</sub> = {fmtVal(b.set_torque_ts, 2)} Nm
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* ── SCROLLABLE FORMULA CARDS BODY ───────────────────────────────── */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6 bg-gray-50">
          {filteredSections.length === 0 ? (
            <div className="text-center py-16 bg-white rounded-2xl border border-gray-200 shadow-sm">
              <p className="text-gray-600 font-medium">
                No formulas match "{searchQuery}".
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setActiveSection("ALL");
                }}
                className="mt-3 px-4 py-2 text-xs font-semibold text-blue-600 bg-blue-50 rounded-lg hover:bg-blue-100"
              >
                Show All Formulas
              </button>
            </div>
          ) : (
            filteredSections.map(({ section, items }) => {
              const SectionIcon = section.icon;
              return (
                <section
                  key={section.id}
                  className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden"
                >
                  {/* Section Header */}
                  <div className="px-6 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-3">
                      <span className="p-2 rounded-lg bg-blue-50 text-blue-600 border border-blue-100">
                        <SectionIcon className="h-4 w-4" />
                      </span>
                      <div>
                        <h3 className="text-sm sm:text-base font-bold text-blue-950">
                          {section.fullTitle}
                        </h3>
                        <p className="text-xs text-gray-500 mt-0.5">
                          {section.subtitle}
                        </p>
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-gray-600 bg-white px-3 py-1 rounded-full border border-gray-200">
                      {items.length} {items.length === 1 ? "Step" : "Steps"}
                    </span>
                  </div>

                  {/* Formula Cards */}
                  <div className="divide-y divide-gray-100">
                    {items.map((item) => {
                      const isHighlighted =
                        initialFormulaId !== null && item.id === initialFormulaId;

                      const liveValue =
                        activeBudgetRow && item.budgetKey
                          ? activeBudgetRow[item.budgetKey]
                          : undefined;

                      return (
                        <div
                          key={item.id}
                          id={`formula-card-${item.id}`}
                          className={`p-5 sm:px-6 transition-colors ${
                            isHighlighted
                              ? "bg-blue-50/60 ring-2 ring-inset ring-blue-400"
                              : "hover:bg-gray-50/60"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <span className="px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide rounded-md bg-blue-50 text-blue-700 border border-blue-200">
                                {item.stepOrder}
                              </span>
                              <h4 className="text-sm sm:text-[15px] font-bold text-gray-900">
                                {item.title}
                              </h4>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              {/* Symbol Pill matching the #e0f2f1 table header */}
                              <span className="px-2.5 py-0.5 text-xs font-serif font-bold rounded-md bg-[#e0f2f1] text-gray-900 border border-teal-300">
                                {item.symbolBadge}
                              </span>

                              {/* Unit Pill */}
                              {item.unit && (
                                <span className="px-2.5 py-0.5 text-[11px] font-semibold rounded-md bg-gray-100 text-gray-700 border border-gray-200">
                                  Unit: {item.unit}
                                </span>
                              )}

                              {/* Live Calculated Value from Current Report */}
                              {liveValue !== undefined && activeBudgetRow && (
                                <span className="px-2.5 py-0.5 text-xs font-bold rounded-md bg-blue-600 text-white shadow-sm">
                                  Result:{" "}
                                  {fmtVal(Number(liveValue), decimalPlaces)}
                                  {item.id === "expanded-u" &&
                                  activeBudgetRow.expanded_un_nm !== null
                                    ? `% (${fmtVal(activeBudgetRow.expanded_un_nm)} Nm)`
                                    : item.id === "errors-as-bep"
                                    ? `% | |bep| = ${fmtVal(activeBudgetRow.max_device_error)}%`
                                    : item.id === "cmc"
                                    ? `% (CMC = ${fmtVal(activeBudgetRow.cmc)} Nm)`
                                    : item.unit === "%"
                                    ? "%"
                                    : ""}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Mathematical Equation Box */}
                          <EquationBox>{item.equation}</EquationBox>

                          {/* Optional Symbol Breakdown Grid */}
                          {item.extraContent}

                          {/* Plain-English Explanation & Source Badge */}
                          <div className="mt-2 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                            <ul className="space-y-1 text-xs sm:text-[13px] text-gray-600 list-disc list-inside">
                              {item.notes.map((note, idx) => (
                                <li key={idx}>{note}</li>
                              ))}
                            </ul>

                            {item.sourceLabel && (
                              <span className="inline-flex items-center self-start sm:self-auto shrink-0 px-2.5 py-0.5 rounded-md bg-gray-100 text-gray-600 border border-gray-200 text-[11px] font-medium">
                                Source: {item.sourceLabel}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })
          )}
        </div>

        {/* ── MODAL FOOTER ─────────────────────────────────────────────────── */}
        <div className="px-6 py-3.5 bg-white border-t border-gray-200 flex flex-wrap items-center justify-between gap-3 text-xs text-gray-500 shrink-0">
          <span>
            Tip: You can also click any symbol header cell in the Uncertainty Budget table to jump directly to its formula.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 bg-blue-600 text-white font-semibold rounded-lg hover:bg-blue-700 transition-colors shadow-sm"
          >
            Close Guide
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default UncertaintyFormulaModal;
