import CoachLayout from "@/components/coach/CoachLayout";
import CarpoolReport from "@/components/reports/CarpoolReport";
import MilestoneChangeLog from "@/components/reports/MilestoneChangeLog";
import StaffTrainingReport from "@/components/reports/StaffTrainingReport";
import StaffPerformanceOverview from "@/components/performance/StaffPerformanceOverview";
import ClassReportWorkspace from "@/components/reports/ClassReportWorkspace";
import InfantFeedingPlanReport from "@/components/reports/InfantFeedingPlanReport";
import { InfantFeedingReport, MealClaimReport, MealProductionReport } from "@/components/reports/MealReports";
import BudgetSpendingReport from "@/components/reports/BudgetSpendingReport";
import MenuCalendarReport from "@/components/reports/MenuCalendarReport";
import { ChildStepsReport, MilestoneProgressReport } from "@/components/reports/MilestoneReports";
import ReportsHub from "@/components/reports/ReportsHub";
import StudentReportWorkspace from "@/components/reports/StudentReportWorkspace";
import { useRouter } from "next/router";

// Coach Reports: same page as the admin's (client request 2026-10-02), with
// the reports coaches can run for their centers.

const Plain = ({ children }) => children;

const REPORTS = {
  "student-performance": { label: "Student Performance", render: () => <StudentReportWorkspace /> },
  "class-performance": { label: "Class Performance", render: () => <ClassReportWorkspace /> },
  "milestone-progress": { label: "Milestone Progress Report", addOn: "STEPS_OF_PROGRESSION", render: () => <MilestoneProgressReport /> },
  "child-steps": { label: "Child Steps of Progression", addOn: "STEPS_OF_PROGRESSION", render: () => <ChildStepsReport /> },
  "infant-feeding-plan": { label: "Infant Feeding Plan", render: () => <InfantFeedingPlanReport /> },
  "infant-feeding": { label: "Infant Feeding Report", render: () => <InfantFeedingReport /> },
  "meal-production": { label: "Meal Production Record", render: () => <MealProductionReport /> },
  "meal-claim": { label: "Meal Claim", ownExport: true, ownPrint: true, render: () => <MealClaimReport /> },
  "menu-calendar": { label: "Menu Calendar", render: () => <MenuCalendarReport /> },
  "meals-served": { label: "Actual Meals Served", render: () => <MenuCalendarReport served /> },
  "budget-spending": { label: "Budget Spending", ownExport: true, ownPrint: true, render: () => <BudgetSpendingReport /> },
  "staff-performance": { label: "Staff Performance", addOn: "STAFF_MANAGEMENT", render: () => <StaffPerformanceOverview Layout={Plain} basePath="/coach/staff-performance" /> },
  "carpool": { label: "Carpool Report", render: () => <CarpoolReport /> },
  "milestone-changes": { label: "Milestone Change Log", addOn: "STEPS_OF_PROGRESSION", render: () => <MilestoneChangeLog /> },
  "staff-training": { label: "Staff Training Report", addOn: "TEACHER_TRAINING", render: () => <StaffTrainingReport /> },
};

const CATEGORIES = [
  { label: "Children & Development", icon: "🧒", keys: ["student-performance", "class-performance", "milestone-progress", "child-steps", "milestone-changes", "carpool"] },
  { label: "Meals", icon: "🍽️", keys: ["infant-feeding-plan", "infant-feeding", "meal-production", "meal-claim", "menu-calendar", "meals-served"] },
  { label: "Finance", icon: "💵", keys: ["budget-spending"] },
  { label: "Staff", icon: "👥", keys: ["staff-performance", "staff-training"] },
].map((cat) => ({ ...cat, reports: cat.keys.map((key) => ({ key, label: REPORTS[key].label, addOn: REPORTS[key].addOn, ownExport: REPORTS[key].ownExport, ownPrint: REPORTS[key].ownPrint })) }));

export default function CoachReports() {
  const router = useRouter();
  const wanted = typeof router.query.report === "string" ? router.query.report : "";
  const key = REPORTS[wanted] ? wanted : "student-performance";
  return (
    <CoachLayout title="Reports" contentMaxWidthClassName="max-w-[1600px]">
      <ReportsHub categories={CATEGORIES} selectedKey={key} hrefFor={(k) => `/coach/reports?report=${k}`}>
        <div key={key}>{REPORTS[key].render()}</div>
      </ReportsHub>
    </CoachLayout>
  );
}
