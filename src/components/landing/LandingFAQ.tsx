import { motion } from "framer-motion";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";

const faqs = [
  { q: "How do I try it?", a: "Click \"Continue as Visitor\" on the sign-in page to explore with generated sample data (nothing is saved), or create an account to work with your own data, which is stored in the database and syncs live across tabs." },
  { q: "Is MedFlow certified for real patient data?", a: "Not yet. MedFlow is a student-built project and has not been audited for HIPAA or similar standards, so please use demo data only. It does enforce role-based access with Postgres row-level security, keeps a database-level audit log, and serves everything over TLS." },
  { q: "Can MedFlow integrate with existing systems?", a: "Absolutely. We support HL7 FHIR, DICOM, and REST APIs for integration with EHR/EMR systems, lab systems, imaging, pharmacy, and billing platforms." },
  { q: "What happens to our data if we cancel?", a: "Your data is yours. We provide full data export in standard formats within 30 days of cancellation. No lock-in, no surprises." },
  { q: "Can I self-host it?", a: "Yes. The code is open source: it is a React + Vite app on top of Supabase, and the repository includes the full database schema as a migration." },
  { q: "What training and support do you provide?", a: "All plans include documentation and email support. Professional and Enterprise plans include live training sessions, a dedicated customer success manager, and 24/7 priority support." },
];

export const LandingFAQ = () => (
  <section className="py-24">
    <div className="max-w-3xl mx-auto px-6">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true }}
        className="text-center mb-12"
      >
        <p className="text-xs uppercase tracking-[0.2em] text-primary mb-3">FAQ</p>
        <h2 className="text-4xl font-extrabold tracking-tight mb-4">
          Questions & <span className="text-gradient-gold">Answers</span>
        </h2>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true }}
      >
        <Accordion type="single" collapsible className="space-y-2">
          {faqs.map((faq, i) => (
            <AccordionItem
              key={i}
              value={`faq-${i}`}
              className="glass-card rounded-2xl px-5 border border-border/30"
            >
              <AccordionTrigger className="text-sm font-medium hover:no-underline py-4">
                {faq.q}
              </AccordionTrigger>
              <AccordionContent className="text-sm text-muted-foreground pb-4">
                {faq.a}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </motion.div>
    </div>
  </section>
);
