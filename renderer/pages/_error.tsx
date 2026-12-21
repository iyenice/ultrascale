import { TriangleAlert } from "lucide-react";

function Error({ statusCode }) {
  return (
    <div className="flex h-screen w-screen flex-col items-center justify-center overflow-hidden bg-base-300">
      <div className="flex flex-col items-center justify-center gap-3">
        <TriangleAlert className="h-10 w-10" />
        <p className="max-w-lg text-balance text-center text-lg font-semibold">
          {statusCode
            ? `Error ${statusCode}: UltraScale could not show this page.`
            : "Something went wrong in UltraScale."}
        </p>
        <p className="max-w-sm text-balance text-center text-sm text-base-content/70">
          If it keeps happening, reset the settings. Your images and models are
          not touched.
        </p>
        <button
          className="btn btn-primary"
          onClick={() => {
            localStorage.clear();
            location.reload();
          }}
        >
          Reset settings and reload
        </button>
      </div>
    </div>
  );
}

Error.getInitialProps = ({ res, err }) => {
  const statusCode = res ? res.statusCode : err ? err.statusCode : 404;
  return { statusCode };
};

export default Error;
