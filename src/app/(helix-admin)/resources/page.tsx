import { Montserrat } from 'next/font/google';
import ResourcesWorkspace from '@/components/resources/ResourcesWorkspace';

/* The page's typeface, loaded for this route only. */
const montserrat = Montserrat({ subsets: ['latin'], variable: '--rs-font', display: 'swap' });

export default function ResourcesPage() {
    return <ResourcesWorkspace fontClass={montserrat.variable} />;
}
