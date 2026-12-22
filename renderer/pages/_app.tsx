import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "../styles/globals.css";
import Head from "next/head";
import { AppProps } from "next/app";
import { Provider } from "jotai";
import { appStore } from "@/atoms/store";
import { Toaster } from "@/components/ui/toaster";

const MyApp = ({ Component, pageProps }: AppProps) => {
  return (
    <>
      <Head>
        <title>UltraScale</title>
      </Head>
      <base href="./" />

      <Provider store={appStore}>
          <Component {...pageProps} data-theme="ultrascale" />
          <Toaster />
      </Provider>
    </>
  );
};

export default MyApp;
